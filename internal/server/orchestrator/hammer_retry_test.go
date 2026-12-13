package orchestrator

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/objects"
	"github.com/looplj/axonhub/internal/server/biz"
	"github.com/looplj/axonhub/llm/httpclient"
	"github.com/looplj/axonhub/llm/pipeline"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func hammerIntPtr(v int) *int { return &v }

func newUpstream429() error {
	return &httpclient.Error{
		StatusCode: http.StatusTooManyRequests,
		Status:     http.StatusText(http.StatusTooManyRequests),
		Body:       []byte(`{"error":{"message":"rate limit exceeded"}}`),
	}
}

func newUpstream500(message string) error {
	return &httpclient.Error{
		StatusCode: http.StatusInternalServerError,
		Status:     http.StatusText(http.StatusInternalServerError),
		Body:       []byte(`{"error":{"message":"` + message + `","code":"get_channel_failed"}}`),
	}
}

func TestClassifyHammerError(t *testing.T) {
	hammer := &objects.ChannelHammerRetry{
		ErrorPatterns: []objects.RetryableErrorPattern{
			{Pattern: "负载已经达到上限"},
			{Pattern: "rate limit exceeded"},
		},
	}

	t.Run("upstream 429 is hammerable and not a hard failure", func(t *testing.T) {
		hammerable, hard := classifyHammerError(newUpstream429(), hammer)
		assert.True(t, hammerable)
		assert.False(t, hard)
	})

	t.Run("pattern-matched 500 is a hard failure", func(t *testing.T) {
		hammerable, hard := classifyHammerError(newUpstream500("当前模型 gpt-6-astra 负载已经达到上限，请稍后重试"), hammer)
		assert.True(t, hammerable)
		assert.True(t, hard)
	})

	t.Run("unmatched 500 is not hammerable", func(t *testing.T) {
		hammerable, hard := classifyHammerError(newUpstream500("upstream connection reset"), hammer)
		assert.False(t, hammerable)
		assert.False(t, hard)
	})

	t.Run("nil hammer config never classifies", func(t *testing.T) {
		hammerable, hard := classifyHammerError(newUpstream429(), nil)
		assert.False(t, hammerable)
		assert.False(t, hard)
	})

	t.Run("local rpm rejection is not hammerable", func(t *testing.T) {
		err := newLocalRPMExhaustedError(&biz.Channel{Channel: &ent.Channel{Name: "test"}}, 10)
		hammerable, hard := classifyHammerError(err, hammer)
		assert.False(t, hammerable)
		assert.False(t, hard)
	})

	t.Run("nil error is not hammerable", func(t *testing.T) {
		hammerable, hard := classifyHammerError(nil, hammer)
		assert.False(t, hammerable)
		assert.False(t, hard)
	})

	t.Run("plain error is not hammerable", func(t *testing.T) {
		hammerable, hard := classifyHammerError(errors.New("boom"), hammer)
		assert.False(t, hammerable)
		assert.False(t, hard)
	})
}

func TestHammerDefaults(t *testing.T) {
	hammer := &objects.ChannelHammerRetry{}

	assert.Equal(t, objects.DefaultHammerRetryDelayMs, hammer.EffectiveDelayMs())
	assert.Equal(t, objects.DefaultHammerMaxRetries, hammer.EffectiveMaxRetries())
	assert.Equal(t, objects.DefaultHammerMaxDurationMs, hammer.EffectiveMaxDurationMs())
	assert.Equal(t, objects.DefaultHammerConsecutiveHardFailures, hammer.EffectiveConsecutiveHardFailureLimit())

	// Explicit values win over defaults.
	custom := &objects.ChannelHammerRetry{
		RetryDelayMs:                hammerIntPtr(250),
		MaxRetries:                  hammerIntPtr(10),
		MaxDurationMs:               hammerIntPtr(30_000),
		ConsecutiveHardFailureLimit: hammerIntPtr(5),
	}
	assert.Equal(t, 250, custom.EffectiveDelayMs())
	assert.Equal(t, 10, custom.EffectiveMaxRetries())
	assert.Equal(t, 30_000, custom.EffectiveMaxDurationMs())
	assert.Equal(t, 5, custom.EffectiveConsecutiveHardFailureLimit())
}

func newHammerOutbound(hammer *objects.ChannelHammerRetry) *PersistentOutboundTransformer {
	channel := &biz.Channel{
		Channel: &ent.Channel{
			Name:     "hammer-test",
			Settings: &objects.ChannelSettings{HammerRetry: hammer},
		},
	}

	return &PersistentOutboundTransformer{
		state: &PersistenceState{
			CurrentCandidate: &ChannelModelsCandidate{Channel: channel},
		},
	}
}

func TestHammerCanRetryBudget(t *testing.T) {
	t.Run("hammerable error retries on same channel", func(t *testing.T) {
		outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})
		allow, handled := outbound.hammerCanRetry(newUpstream429())
		assert.True(t, allow)
		assert.True(t, handled)
		assert.Equal(t, 1, outbound.state.HammerAttempts)
	})

	t.Run("attempts budget stops hammering", func(t *testing.T) {
		outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(3)})
		for i := 0; i < 3; i++ {
			_, handled := outbound.hammerCanRetry(newUpstream429())
			assert.True(t, handled)
		}
		allow, handled := outbound.hammerCanRetry(newUpstream429())
		assert.False(t, allow)
		assert.True(t, handled)
	})

	t.Run("consecutive hard failures trip the fuse", func(t *testing.T) {
		outbound := newHammerOutbound(&objects.ChannelHammerRetry{
			MaxRetries:                  hammerIntPtr(100),
			ConsecutiveHardFailureLimit: hammerIntPtr(2),
			ErrorPatterns:               []objects.RetryableErrorPattern{{Pattern: "负载已经达到上限"}},
		})

		rateLimited := newUpstream500("当前模型 gpt-6-astra 负载已经达到上限，请稍后重试")

		// First hard failure: still hammering.
		allow, _ := outbound.hammerCanRetry(rateLimited)
		assert.True(t, allow)

		// A 429 resets the fuse.
		allow, _ = outbound.hammerCanRetry(newUpstream429())
		assert.True(t, allow)

		// Two consecutive hard failures after the reset: fuse trips.
		allow, _ = outbound.hammerCanRetry(rateLimited)
		assert.True(t, allow)
		allow, handled := outbound.hammerCanRetry(rateLimited)
		assert.False(t, allow)
		assert.True(t, handled)
	})

	t.Run("non-hammerable error is not handled", func(t *testing.T) {
		outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})
		allow, handled := outbound.hammerCanRetry(errors.New("boom"))
		assert.False(t, allow)
		assert.False(t, handled)
	})

	t.Run("hammer disabled falls through", func(t *testing.T) {
		outbound := newHammerOutbound(nil)
		allow, handled := outbound.hammerCanRetry(newUpstream429())
		assert.False(t, allow)
		assert.False(t, handled)
	})
}

func TestHammerCanRetryInCanRetry(t *testing.T) {
	// The full CanRetry path: a hammer channel must retry an upstream 429 on
	// the same channel even though the default policy switches channels.
	outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})
	assert.True(t, outbound.CanRetry(newUpstream429()))

	// A channel without hammer retry keeps the default 429 switch behaviour,
	// but only while another candidate is available to switch to.
	outbound = newHammerOutbound(nil)
	outbound.state.ChannelModelsCandidates = []*ChannelModelsCandidate{
		outbound.state.CurrentCandidate,
		newHammerOutbound(nil).state.CurrentCandidate,
	}
	assert.False(t, outbound.CanRetry(newUpstream429()))

	// Ordinary channels follow beta12's explicit 429 opt-in, even on the last candidate.
	outbound = newHammerOutbound(nil)
	assert.False(t, outbound.CanRetry(newUpstream429()))
	outbound.state.CurrentCandidate.Channel.Settings = &objects.ChannelSettings{RetryableStatusCodes: []int{429}}
	assert.True(t, outbound.CanRetry(newUpstream429()))
}

func TestHammerSameChannelBudgetInterface(t *testing.T) {
	outbound := newHammerOutbound(&objects.ChannelHammerRetry{RetryDelayMs: hammerIntPtr(250)})
	assert.True(t, outbound.OverridesSameChannelLimit())
	assert.Equal(t, 250*time.Millisecond, outbound.SameChannelRetryDelay())

	outbound = newHammerOutbound(nil)
	assert.False(t, outbound.OverridesSameChannelLimit())
	assert.Equal(t, time.Duration(0), outbound.SameChannelRetryDelay())
}

func TestHammerStateResetsOnChannelSwitch(t *testing.T) {
	outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})

	// Burn most of the budget on channel A.
	for i := 0; i < 4; i++ {
		allow, handled := outbound.hammerCanRetry(newUpstream429())
		assert.True(t, allow)
		assert.True(t, handled)
	}
	assert.Equal(t, 4, outbound.state.HammerAttempts)
	assert.False(t, outbound.state.HammerStartedAt.IsZero())

	// Image pruning only affects one attempt. A retry retains the channel
	// budget and the request-wide reasoning recovery flag.
	outbound.state.CurrentCandidate.Models = []biz.ChannelModelEntry{{ActualModel: "test-model"}}
	outbound.state.SkipRequestBodyPassThrough = true
	outbound.state.ReasoningStripped = true
	require.NoError(t, outbound.PrepareForRetry(t.Context()))
	assert.False(t, outbound.state.SkipRequestBodyPassThrough)
	assert.True(t, outbound.state.ReasoningStripped)
	assert.Equal(t, 4, outbound.state.HammerAttempts)

	// Set up a second candidate so NextChannel has somewhere to go, then
	// switch — the hammer budget must reset.
	outbound.state.ChannelModelsCandidates = []*ChannelModelsCandidate{
		outbound.state.CurrentCandidate,
		newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)}).state.CurrentCandidate,
	}
	outbound.state.SkipRequestBodyPassThrough = true
	err := outbound.NextChannel(context.Background())
	require.NoError(t, err)
	assert.False(t, outbound.state.SkipRequestBodyPassThrough)
	assert.True(t, outbound.state.ReasoningStripped)
	assert.Zero(t, outbound.state.HammerAttempts)
	assert.True(t, outbound.state.HammerStartedAt.IsZero())
	assert.Zero(t, outbound.state.HammerConsecutiveHardFails)

	// The new channel starts with a full budget.
	allow, handled := outbound.hammerCanRetry(newUpstream429())
	assert.True(t, allow)
	assert.True(t, handled)
	assert.Equal(t, 1, outbound.state.HammerAttempts)
}

func TestHammerableFlagOnPerformanceRecord(t *testing.T) {
	// The performance middleware marks hammerable failures so auto-disable
	// can skip them. Verify the classification feeding that flag directly.
	hammer := &objects.ChannelHammerRetry{
		ErrorPatterns: []objects.RetryableErrorPattern{{Pattern: "负载已经达到上限"}},
	}

	// Upstream 429 and pattern-matched errors are hammerable.
	hammerable, _ := classifyHammerError(newUpstream429(), hammer)
	assert.True(t, hammerable)
	hammerable, _ = classifyHammerError(newUpstream500("当前模型 gpt-6-astra 负载已经达到上限，请稍后重试"), hammer)
	assert.True(t, hammerable)

	// Unrelated failures on the same hammer channel are NOT hammerable and
	// must still feed auto-disable (the channel may be genuinely broken).
	hammerable, _ = classifyHammerError(newUpstream500("internal server error"), hammer)
	assert.False(t, hammerable)
}

// TestHammerRetryOnTraceStickyCandidate reproduces the production failure on
// channel 10 (agentrouter/gpt-6-astra): with
// trace_sticky_mode=prefer_previous_channel, every request after the first in a
// trace routes to the previous channel as a TraceSticky candidate. The sticky
// one-shot rule used to return false from CanRetry before hammer classification
// ran, so the configured hammer budget was silently discarded and an upstream
// 429 failed after a single attempt.
func TestHammerRetryOnTraceStickyCandidate(t *testing.T) {
	newSticky := func(hammer *objects.ChannelHammerRetry) *PersistentOutboundTransformer {
		outbound := newHammerOutbound(hammer)
		outbound.state.CurrentCandidate.TraceSticky = true

		return outbound
	}

	t.Run("hammer channel keeps hammering an upstream 429 while sticky", func(t *testing.T) {
		outbound := newSticky(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})

		require.True(t, outbound.CanRetry(newUpstream429()),
			"sticky hammer candidate must consume its hammer budget, not fail after one attempt")
		assert.Equal(t, 1, outbound.state.HammerAttempts)
	})

	t.Run("hammer channel keeps hammering a pattern-matched 500 while sticky", func(t *testing.T) {
		outbound := newSticky(&objects.ChannelHammerRetry{
			MaxRetries:    hammerIntPtr(5),
			ErrorPatterns: []objects.RetryableErrorPattern{{Pattern: "负载已经达到上限"}},
		})

		err := newUpstream500("当前模型 gpt-6-astra 负载已经达到上限，请稍后重试")
		require.True(t, outbound.CanRetry(err))
		assert.Equal(t, 1, outbound.state.HammerAttempts)
	})

	t.Run("sticky hammer budget is still bounded", func(t *testing.T) {
		outbound := newSticky(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(3)})

		assert.True(t, outbound.CanRetry(newUpstream429()))
		assert.True(t, outbound.CanRetry(newUpstream429()))
		assert.False(t, outbound.CanRetry(newUpstream429()),
			"the hammer attempt budget must still terminate a sticky candidate")
	})

	t.Run("non-hammerable error ignores hammer config", func(t *testing.T) {
		outbound := newSticky(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})

		assert.False(t, outbound.CanRetry(errors.New("upstream connection reset")),
			"a non-hammerable error must not consume a hammer attempt")
		assert.Zero(t, outbound.state.HammerAttempts,
			"classification must not consume hammer budget")
	})

	t.Run("sticky candidate without hammer follows the normal 429 rule", func(t *testing.T) {
		outbound := newSticky(nil)

		// Sticky channels use the same explicit 429 opt-in as ordinary channels.
		assert.False(t, outbound.CanRetry(newUpstream429()))
		outbound.state.CurrentCandidate.Channel.Settings = &objects.ChannelSettings{RetryableStatusCodes: []int{429}}
		assert.True(t, outbound.CanRetry(newUpstream429()))
		assert.Zero(t, outbound.state.HammerAttempts,
			"a channel without hammer config must not consume a hammer budget")
	})

	t.Run("sticky candidate without hammer switches channel while a fallback exists", func(t *testing.T) {
		outbound := newSticky(nil)
		outbound.state.ChannelModelsCandidates = []*ChannelModelsCandidate{
			outbound.state.CurrentCandidate,
			{Channel: outbound.state.CurrentCandidate.Channel},
		}

		assert.False(t, outbound.CanRetry(newUpstream429()))
	})

	t.Run("hammerEligible does not consume budget", func(t *testing.T) {
		outbound := newSticky(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(5)})

		for range 3 {
			assert.True(t, outbound.hammerEligible(newUpstream429()))
		}

		assert.Zero(t, outbound.state.HammerAttempts)
		assert.True(t, outbound.state.HammerStartedAt.IsZero())
	})
}

// Non-contention 5xx and empty responses intentionally stay on a hammer
// channel indefinitely. They must not consume the bounded 429 hammer budget.
func TestHammerKeepsRetrying5xxAndEmptyResponses(t *testing.T) {
	for _, err := range []error{newUpstream500("internal server error"), pipeline.ErrEmptyResponse} {
		t.Run(err.Error(), func(t *testing.T) {
			outbound := newHammerOutbound(&objects.ChannelHammerRetry{MaxRetries: hammerIntPtr(2)})
			for range 20 {
				require.True(t, outbound.OverridesSameChannelLimit())
				require.True(t, outbound.CanRetry(err))
			}
			require.Zero(t, outbound.state.HammerAttempts)
		})
	}
}
