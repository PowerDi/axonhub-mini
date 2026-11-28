package biz

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/samber/lo"
	"github.com/stretchr/testify/require"

	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/ent/channel"
	"github.com/looplj/axonhub/internal/objects"
	"github.com/looplj/axonhub/llm/httpclient"
)

func TestUpdateChannelSettingsInput_Apply(t *testing.T) {
	base := &objects.ChannelSettings{
		ExtraModelPrefix:         "deepseek",
		AutoTrimedModelPrefixes:  []string{"openai"},
		HideOriginalModels:       true,
		LowercaseModelID:         true,
		SyncModelPrices:          true,
		PreferResponsesWebSocket: true,
		Proxy:                    &httpclient.ProxyConfig{Type: "http", URL: "http://proxy.example.com:8080"},
		RateLimit:                &objects.ChannelRateLimit{RPM: lo.ToPtr(int64(60))},
		RetryableStatusCodes:     []int{429},
	}

	t.Run("nil patch keeps base", func(t *testing.T) {
		var patch *UpdateChannelSettingsInput
		merged := patch.Apply(base)
		require.Equal(t, *base, merged)
	})

	t.Run("nil base starts from zero settings", func(t *testing.T) {
		patch := &UpdateChannelSettingsInput{ExtraModelPrefix: lo.ToPtr("anthropic")}
		merged := patch.Apply(nil)
		require.Equal(t, "anthropic", merged.ExtraModelPrefix)
		require.Nil(t, merged.Proxy)
		require.Nil(t, merged.RateLimit)
	})

	t.Run("absent fields keep stored values", func(t *testing.T) {
		patch := &UpdateChannelSettingsInput{
			ExtraModelPrefix: lo.ToPtr("anthropic"),
		}
		merged := patch.Apply(base)
		require.Equal(t, "anthropic", merged.ExtraModelPrefix)
		require.True(t, merged.HideOriginalModels)
		require.True(t, merged.LowercaseModelID)
		require.True(t, merged.SyncModelPrices)
		require.True(t, merged.PreferResponsesWebSocket)
		require.Equal(t, []string{"openai"}, merged.AutoTrimedModelPrefixes)
		require.Equal(t, base.Proxy, merged.Proxy)
		require.Equal(t, base.RateLimit, merged.RateLimit)
		require.Equal(t, []int{429}, merged.RetryableStatusCodes)
	})

	t.Run("absent api key policy keeps stored values", func(t *testing.T) {
		stored := &objects.ChannelSettings{
			APIKeyStrategy:              lo.ToPtr("round_robin"),
			APIKeyRoundRobinSwitchAfter: lo.ToPtr(3),
		}
		patch := &UpdateChannelSettingsInput{ExtraModelPrefix: lo.ToPtr("anthropic")}
		merged := patch.Apply(stored)
		require.Equal(t, "round_robin", *merged.APIKeyStrategy)
		require.Equal(t, 3, *merged.APIKeyRoundRobinSwitchAfter)
	})

	t.Run("present api key policy replaces stored values", func(t *testing.T) {
		stored := &objects.ChannelSettings{
			APIKeyStrategy:              lo.ToPtr("round_robin"),
			APIKeyRoundRobinSwitchAfter: lo.ToPtr(3),
		}
		patch := &UpdateChannelSettingsInput{
			APIKeyStrategy:              lo.ToPtr("priority"),
			APIKeyRoundRobinSwitchAfter: lo.ToPtr(1),
		}
		merged := patch.Apply(stored)
		require.Equal(t, "priority", *merged.APIKeyStrategy)
		require.Equal(t, 1, *merged.APIKeyRoundRobinSwitchAfter)
	})

	t.Run("present fields replace stored values", func(t *testing.T) {
		patch := &UpdateChannelSettingsInput{
			ExtraModelPrefix:         lo.ToPtr(""),
			HideOriginalModels:       lo.ToPtr(false),
			SyncModelPrices:          lo.ToPtr(false),
			PreferResponsesWebSocket: lo.ToPtr(false),
			Proxy:                    &httpclient.ProxyConfig{Type: "socks5", URL: "socks5://other.example.com:1080"},
			RateLimit:                &objects.ChannelRateLimit{TPM: lo.ToPtr(int64(1000))},
		}
		merged := patch.Apply(base)
		require.Equal(t, "", merged.ExtraModelPrefix)
		require.False(t, merged.HideOriginalModels)
		require.False(t, merged.SyncModelPrices)
		require.False(t, merged.PreferResponsesWebSocket)
		require.Equal(t, patch.Proxy, merged.Proxy)
		require.Equal(t, patch.RateLimit, merged.RateLimit)
		// Untouched fields survive.
		require.True(t, merged.LowercaseModelID)
	})

	t.Run("explicitly empty list clears, absent list keeps", func(t *testing.T) {
		patch := &UpdateChannelSettingsInput{
			AutoTrimedModelPrefixes: []string{},
			RetryableStatusCodes:    nil,
		}
		merged := patch.Apply(base)
		require.Empty(t, merged.AutoTrimedModelPrefixes)
		require.NotNil(t, merged.AutoTrimedModelPrefixes)
		require.Equal(t, []int{429}, merged.RetryableStatusCodes)
	})
}

func TestChannelService_UpdateChannelSettings_PreservesUntouchedFields(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := channelAutoPriceTestContext(client)

	created, err := svc.CreateChannel(ctx, ent.CreateChannelInput{
		Type:            channel.TypeOpenai,
		Name:            "Settings Patch",
		BaseURL:         lo.ToPtr("https://api.openai.com/v1"),
		Credentials:     objects.ChannelCredentials{APIKey: "key"},
		SupportedModels: []string{"gpt-test"},
		Settings: &objects.ChannelSettings{
			ExtraModelPrefix: "deepseek",
			RateLimit:        &objects.ChannelRateLimit{RPM: lo.ToPtr(int64(60))},
		},
	})
	require.NoError(t, err)

	// Patch a single field; every other stored setting must survive.
	updated, err := svc.UpdateChannelSettings(ctx, created.ID, &UpdateChannelSettingsInput{
		ExtraModelPrefix: lo.ToPtr("anthropic"),
	})
	require.NoError(t, err)
	require.NotNil(t, updated.Settings)
	require.Equal(t, "anthropic", updated.Settings.ExtraModelPrefix)
	require.Equal(t, lo.ToPtr(int64(60)), updated.Settings.RateLimit.RPM)

	// The channel itself is untouched by a settings-only patch.
	require.Equal(t, created.Name, updated.Name)
	require.Equal(t, created.Type, updated.Type)

	// Patching again keeps the previously patched value.
	updated, err = svc.UpdateChannelSettings(ctx, created.ID, &UpdateChannelSettingsInput{
		HideOriginalModels: lo.ToPtr(true),
	})
	require.NoError(t, err)
	require.Equal(t, "anthropic", updated.Settings.ExtraModelPrefix)
	require.True(t, updated.Settings.HideOriginalModels)
	require.Equal(t, lo.ToPtr(int64(60)), updated.Settings.RateLimit.RPM)

	// A missing channel surfaces as an error.
	_, err = svc.UpdateChannelSettings(ctx, created.ID+1000, &UpdateChannelSettingsInput{})
	require.Error(t, err)
}

func TestChannelService_UpdateChannelSettings_ConcurrentPatchesBothSurvive(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := channelAutoPriceTestContext(client)

	created, err := svc.CreateChannel(ctx, ent.CreateChannelInput{
		Type:            channel.TypeOpenai,
		Name:            "Settings Patch Race",
		BaseURL:         lo.ToPtr("https://api.openai.com/v1"),
		Credentials:     objects.ChannelCredentials{APIKey: "key"},
		SupportedModels: []string{"gpt-test"},
	})
	require.NoError(t, err)

	// Concurrent patches to different fields must all survive: the merge is
	// optimistic-locked against the version it read, and a conflicting commit
	// triggers a re-read and re-merge instead of overwriting the other patch.
	const patches = 4

	var wg sync.WaitGroup
	errs := make([]error, patches)
	for i := range patches {
		patch := &UpdateChannelSettingsInput{}
		switch i % 4 {
		case 0:
			patch.ExtraModelPrefix = lo.ToPtr(fmt.Sprintf("prefix-%d", i))
		case 1:
			patch.HideOriginalModels = lo.ToPtr(true)
		case 2:
			patch.LowercaseModelID = lo.ToPtr(true)
		case 3:
			patch.HideMappedModels = lo.ToPtr(true)
		}
		wg.Go(func() {
			_, errs[i] = svc.UpdateChannelSettings(ctx, created.ID, patch)
		})
	}
	wg.Wait()
	for i, err := range errs {
		require.NoError(t, err, "patch %d", i)
	}

	final, err := client.Channel.Get(ctx, created.ID)
	require.NoError(t, err)
	require.NotNil(t, final.Settings)
	require.Regexp(t, `^prefix-\d+$`, final.Settings.ExtraModelPrefix)
	require.True(t, final.Settings.HideOriginalModels)
	require.True(t, final.Settings.LowercaseModelID)
	require.True(t, final.Settings.HideMappedModels)
}

func TestChannelService_UpdateChannelSettingsVersionGuard(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := channelAutoPriceTestContext(client)

	created, err := svc.CreateChannel(ctx, ent.CreateChannelInput{
		Type:            channel.TypeOpenai,
		Name:            "Settings Version Guard",
		BaseURL:         lo.ToPtr("https://api.openai.com/v1"),
		Credentials:     objects.ChannelCredentials{APIKey: "key"},
		SupportedModels: []string{"gpt-test"},
	})
	require.NoError(t, err)

	// An update guarded by a stale version fails instead of committing.
	stale := created.UpdatedAt.Add(-time.Nanosecond)
	_, err = svc.UpdateChannel(withChannelExpectedVersion(ctx, stale), created.ID, &ent.UpdateChannelInput{Name: lo.ToPtr("Renamed")})
	require.ErrorIs(t, err, ErrChannelUpdatedConcurrently)
}

func TestUpdateChannelSettingsInput_MiniFields(t *testing.T) {
	stored := &objects.ChannelSettings{
		HammerRetry: &objects.ChannelHammerRetry{MaxRetries: lo.ToPtr(3)}, ReasoningFilter: true,
		ModelAPIFormatPolicies:  []objects.ModelAPIFormatPolicy{{Model: "test-model", Exclude: []string{"openai/responses"}}},
		MaxSingleChannelRetries: lo.ToPtr(3), ResponseTimeout: &objects.ChannelResponseTimeoutSettings{},
	}
	merged := (&UpdateChannelSettingsInput{APIKeyStrategy: lo.ToPtr("round_robin")}).Apply(stored)
	require.Equal(t, stored.HammerRetry, merged.HammerRetry)
	require.Equal(t, stored.ReasoningFilter, merged.ReasoningFilter)
	require.Equal(t, stored.ModelAPIFormatPolicies, merged.ModelAPIFormatPolicies)
	require.Equal(t, stored.MaxSingleChannelRetries, merged.MaxSingleChannelRetries)
	require.Equal(t, stored.ResponseTimeout, merged.ResponseTimeout)
	patch := &UpdateChannelSettingsInput{
		HammerRetry: &objects.ChannelHammerRetry{MaxRetries: lo.ToPtr(1)}, ReasoningFilter: lo.ToPtr(false),
		ModelAPIFormatPolicies: []objects.ModelAPIFormatPolicy{}, MaxSingleChannelRetries: lo.ToPtr(0),
		ResponseTimeout: &objects.ChannelResponseTimeoutSettings{},
	}
	merged = patch.Apply(stored)
	require.Equal(t, 1, *merged.HammerRetry.MaxRetries)
	require.False(t, merged.ReasoningFilter)
	require.Empty(t, merged.ModelAPIFormatPolicies)
	require.Zero(t, *merged.MaxSingleChannelRetries)
	require.Equal(t, patch.ResponseTimeout, merged.ResponseTimeout)
	require.Equal(t, 3, *stored.HammerRetry.MaxRetries, "patching must not mutate cached settings")
	require.True(t, stored.ReasoningFilter)
	require.Len(t, stored.ModelAPIFormatPolicies, 1)
}

// Insert a real settings PATCH at the final model-update mutation boundary.
// This deterministic interleaving catches a stale settings snapshot overwrite
// without relying on goroutine timing or SQLite cross-connection locks.
func TestModelOnlyUpdatePreservesInterleavedSettingsPatch(t *testing.T) {
	ctx, svc := setupRoutabilityDB(t)
	client := svc.entFromContext(ctx)
	created := createRoutabilityChannel(t, ctx, client, "model-only-settings", channel.StatusDisabled,
		&objects.ChannelSettings{ExtraModelPrefix: "keep", ReasoningFilter: false}, nil)
	patched := false
	client.Channel.Use(func(next ent.Mutator) ent.Mutator {
		return ent.MutateFunc(func(ctx context.Context, mutation ent.Mutation) (ent.Value, error) {
			cm := mutation.(*ent.ChannelMutation)
			if _, changesModels := cm.SupportedModels(); changesModels && !patched {
				patched = true
				_, err := svc.UpdateChannelSettings(ctx, created.ID, &UpdateChannelSettingsInput{
					ReasoningFilter: lo.ToPtr(true), MaxSingleChannelRetries: lo.ToPtr(7),
				})
				if err != nil {
					return nil, err
				}
			}
			return next.Mutate(ctx, mutation)
		})
	})
	input := &ent.UpdateChannelInput{SupportedModels: []string{"deepseek-chat", "new-model"}}
	updated, err := svc.UpdateChannel(ctx, created.ID, input)
	require.NoError(t, err)
	require.True(t, patched)
	require.Equal(t, input.SupportedModels, updated.SupportedModels)
	require.True(t, updated.Settings.ReasoningFilter, "model-only update must not overwrite the later PATCH")
	require.Equal(t, 7, *updated.Settings.MaxSingleChannelRetries)
	require.Equal(t, "keep", updated.Settings.ExtraModelPrefix)
	require.Nil(t, input.Settings, "model-only edits must not acquire a settings write")
}
