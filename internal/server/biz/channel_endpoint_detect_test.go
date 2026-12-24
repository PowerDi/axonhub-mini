package biz

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/looplj/axonhub/internal/authz"
	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/ent/channel"
	"github.com/looplj/axonhub/internal/objects"
	"github.com/looplj/axonhub/llm/httpclient"
)

type endpointDetectTransport struct {
	mu        sync.Mutex
	requests  []string
	responder func(req *http.Request) (*http.Response, error)
}

func (t *endpointDetectTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	t.mu.Lock()
	t.requests = append(t.requests, req.URL.Path)
	t.mu.Unlock()

	return t.responder(req)
}

func newEndpointDetectTestChannel(t *testing.T, ctx context.Context, client *ent.Client, baseURL string) *ent.Channel {
	t.Helper()

	ch, err := client.Channel.Create().
		SetType(channel.TypeOpenai).
		SetName("detect").
		SetBaseURL(baseURL).
		SetCredentials(objects.ChannelCredentials{APIKey: "test-key"}).
		SetSupportedModels([]string{"gpt-4o-mini"}).
		SetDefaultTestModel("gpt-4o-mini").
		Save(ctx)
	require.NoError(t, err)

	return ch
}

func TestDetectChannelEndpoints_UsesSupportedGeminiModel(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()
	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	var geminiPath string
	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			if strings.Contains(req.URL.Path, "/models/") {
				geminiPath = req.URL.Path
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(strings.NewReader(`{"candidates":[{"content":{"parts":[{"text":"pong"}]}}]}`)),
				}, nil
			}
			return &http.Response{
				StatusCode: http.StatusBadRequest,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"error":{"message":"invalid request"}}`)),
			}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch := newEndpointDetectTestChannel(t, ctx, client, "https://upstream.example/v1")
	_, err := client.Channel.UpdateOneID(ch.ID).SetType(channel.TypeOpenaiMultiprotocol).SetSupportedModels([]string{"gpt-4o-mini", "gemini-2.5-flash"}).Save(ctx)
	require.NoError(t, err)

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{ChannelID: objects.GUID{Type: "Channel", ID: ch.ID}})
	require.NoError(t, err)
	require.Contains(t, geminiPath, "/models/gemini-2.5-flash:generateContent")
	geminiSupported := false
	for _, endpoint := range payload.Endpoints {
		if endpoint.APIFormat == "gemini/contents" {
			geminiSupported = endpoint.Supported
		}
	}
	require.True(t, geminiSupported)
}

func TestDetectChannelEndpoints_DoesNotProbeGeminiWithoutGeminiModel(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()
	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusBadRequest, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})
	ch := newEndpointDetectTestChannel(t, ctx, client, "https://upstream.example/v1")
	_, err := client.Channel.UpdateOneID(ch.ID).SetType(channel.TypeOpenaiMultiprotocol).Save(ctx)
	require.NoError(t, err)

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{ChannelID: objects.GUID{Type: "Channel", ID: ch.ID}})
	require.NoError(t, err)
	var geminiResult *DetectedChannelEndpoint
	for i := range payload.Endpoints {
		if payload.Endpoints[i].APIFormat == "gemini/contents" {
			geminiResult = &payload.Endpoints[i]
		}
	}
	require.NotNil(t, geminiResult)
	require.False(t, geminiResult.Supported)
	require.Equal(t, endpointDetectReasonInvalid, geminiResult.Reason)
	require.Len(t, transport.requests, 3)
}

func TestDetectChannelEndpoints_GeminiRequiresNativeSuccess(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()
	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	ch := newEndpointDetectTestChannel(t, ctx, client, "https://upstream.example")
	_, err := client.Channel.UpdateOneID(ch.ID).SetType(channel.TypeOpenaiMultiprotocol).Save(ctx)
	require.NoError(t, err)

	for _, tc := range []struct {
		name, body, reason string
		status             int
	}{
		{"empty candidate", `{"candidates":[{}]}`, endpointDetectReasonInvalid, http.StatusOK},
		{"other protocol", `{"choices":[{"message":{"content":"pong"}}]}`, endpointDetectReasonInvalid, http.StatusOK},
		{"unsupported model", `{"error":{"message":"model not supported"}}`, endpointDetectReasonInvalid, http.StatusBadRequest},
		{"auth", `{}`, endpointDetectReasonAuthError, http.StatusUnauthorized},
		{"rate limited", `{}`, endpointDetectReasonRateLimited, http.StatusTooManyRequests},
		{"missing", `{}`, endpointDetectReasonNotFound, http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			transport := &endpointDetectTransport{responder: func(req *http.Request) (*http.Response, error) {
				status, body := http.StatusOK, `{}`
				if strings.HasSuffix(req.URL.Path, "/models/gemini-explicit:generateContent") {
					status, body = tc.status, tc.body
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			}}
			svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})
			model := "gemini-explicit"
			payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
				ChannelID: objects.GUID{Type: "Channel", ID: ch.ID}, Model: &model,
			})
			require.NoError(t, err)
			require.Contains(t, payload.Endpoints, DetectedChannelEndpoint{
				APIFormat: "gemini/contents", StatusCode: tc.status, Reason: tc.reason,
			})
		})
	}
}

func TestDetectChannelEndpoints_ClassifiesProtocols(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			status := http.StatusBadRequest
			switch {
			case strings.HasSuffix(req.URL.Path, "/chat/completions"):
				status = http.StatusNotFound
			case strings.HasSuffix(req.URL.Path, "/messages"):
				status = http.StatusUnauthorized
			}

			return &http.Response{
				StatusCode: status,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"error":{"message":"probe"}}`)),
			}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch := newEndpointDetectTestChannel(t, ctx, client, "https://upstream.example")

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
		ChannelID: objects.GUID{Type: "Channel", ID: ch.ID},
	})
	require.NoError(t, err)
	require.Len(t, payload.Endpoints, 3)

	byFormat := map[string]DetectedChannelEndpoint{}
	for _, ep := range payload.Endpoints {
		byFormat[ep.APIFormat] = ep
	}

	chat := byFormat["openai/chat_completions"]
	require.False(t, chat.Supported)
	require.Equal(t, http.StatusNotFound, chat.StatusCode)
	require.Equal(t, endpointDetectReasonNotFound, chat.Reason)

	responses := byFormat["openai/responses"]
	require.True(t, responses.Supported)
	require.Equal(t, http.StatusBadRequest, responses.StatusCode)
	require.Equal(t, endpointDetectReasonSupported, responses.Reason)

	anthropic := byFormat["anthropic/messages"]
	require.False(t, anthropic.Supported)
	require.Equal(t, http.StatusUnauthorized, anthropic.StatusCode)
	require.Equal(t, endpointDetectReasonAuthError, anthropic.Reason)

	require.Len(t, transport.requests, 3)
}

func TestDetectChannelEndpoints_TransportErrorIsUnreachable(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			if strings.HasSuffix(req.URL.Path, "/responses") {
				return nil, io.ErrUnexpectedEOF
			}

			return &http.Response{
				StatusCode: http.StatusBadRequest,
				Header:     http.Header{},
				Body:       io.NopCloser(strings.NewReader(`{}`)),
			}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch := newEndpointDetectTestChannel(t, ctx, client, "https://upstream.example")

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
		ChannelID: objects.GUID{Type: "Channel", ID: ch.ID},
	})
	require.NoError(t, err)

	byFormat := map[string]DetectedChannelEndpoint{}
	for _, ep := range payload.Endpoints {
		byFormat[ep.APIFormat] = ep
	}

	require.False(t, byFormat["openai/responses"].Supported)
	require.Equal(t, endpointDetectReasonUnreachable, byFormat["openai/responses"].Reason)
	require.True(t, byFormat["openai/chat_completions"].Supported)
}

// A channel that already exposes a format must be probed with its real
// outbound. ollama_anthropic authenticates with Bearer, while the generic
// Anthropic transformer uses X-API-Key, so reusing the configured outbound is
// what keeps the probe from reporting a false auth error.
func TestDetectChannelEndpoints_ReusesConfiguredOutboundAuth(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			status := http.StatusBadRequest
			if req.Header.Get("Authorization") != "Bearer test-key" {
				status = http.StatusUnauthorized
			}

			return &http.Response{
				StatusCode: status,
				Header:     http.Header{},
				Body:       io.NopCloser(strings.NewReader(`{}`)),
			}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch, err := client.Channel.Create().
		SetType(channel.TypeOllamaAnthropic).
		SetName("ollama-anthropic").
		SetBaseURL("https://ollama.example").
		SetCredentials(objects.ChannelCredentials{APIKey: "test-key"}).
		SetSupportedModels([]string{"llama3"}).
		SetDefaultTestModel("llama3").
		Save(ctx)
	require.NoError(t, err)

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
		ChannelID: objects.GUID{Type: "Channel", ID: ch.ID},
	})
	require.NoError(t, err)

	byFormat := map[string]DetectedChannelEndpoint{}
	for _, ep := range payload.Endpoints {
		byFormat[ep.APIFormat] = ep
	}

	messages := byFormat["anthropic/messages"]
	require.True(t, messages.Supported)
	require.Equal(t, http.StatusBadRequest, messages.StatusCode)
}

// Antigravity stores a refresh token in the legacy API key field and a real
// OAuth credential beside it. Enabled API keys are therefore empty.
// Detecting chat, responses, and messages must report those formats as invalid.
// getAPIKeyProvider returns an error when no API key can be selected, and
// detection records that error instead of exiting the process.
func TestDetectChannelEndpoints_OAuthOnlyAntigravityDoesNotPanic(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			t.Errorf("oauth-only channel must not probe %s", req.URL.Path)
			return nil, io.ErrUnexpectedEOF
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch, err := client.Channel.Create().
		SetType(channel.TypeAntigravity).
		SetName("Google").
		SetBaseURL("https://upstream.example").
		SetCredentials(objects.ChannelCredentials{
			APIKey: "refresh-token|project-id",
			OAuth: &objects.OAuthCredentials{
				AccessToken:  "access-token",
				RefreshToken: "refresh-token",
				ExpiresAt:    time.Now().Add(time.Hour),
			},
		}).
		SetSupportedModels([]string{"gemini-2.5-pro"}).
		SetDefaultTestModel("gemini-2.5-pro").
		Save(ctx)
	require.NoError(t, err)

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
		ChannelID: objects.GUID{Type: "Channel", ID: ch.ID},
	})
	require.NoError(t, err)
	require.Len(t, payload.Endpoints, 3)

	for _, ep := range payload.Endpoints {
		require.False(t, ep.Supported)
		require.Equal(t, endpointDetectReasonInvalid, ep.Reason)
		require.Zero(t, ep.StatusCode)
	}

	require.Empty(t, transport.requests)
}

// A format the OAuth channel already exposes keeps its real outbound.
// Formats that would need an API key are invalid and are not probed.
func TestDetectChannelEndpoints_ReusesOAuthOutbound(t *testing.T) {
	svc, client := setupTestChannelService(t)
	defer client.Close()

	ctx := authz.WithTestBypass(ent.NewContext(context.Background(), client))

	transport := &endpointDetectTransport{
		responder: func(req *http.Request) (*http.Response, error) {
			status := http.StatusBadRequest
			if req.Header.Get("Authorization") != "Bearer oauth-access-token" {
				status = http.StatusUnauthorized
			}

			return &http.Response{
				StatusCode: status,
				Header:     http.Header{},
				Body:       io.NopCloser(strings.NewReader(`{}`)),
			}, nil
		},
	}
	svc.httpClient = httpclient.NewHttpClientWithClient(&http.Client{Transport: transport})

	ch, err := client.Channel.Create().
		SetType(channel.TypeClaudecode).
		SetName("claude-code").
		SetBaseURL("https://upstream.example").
		SetCredentials(objects.ChannelCredentials{
			OAuth: &objects.OAuthCredentials{
				AccessToken:  "oauth-access-token",
				RefreshToken: "oauth-refresh-token",
				ExpiresAt:    time.Now().Add(time.Hour),
			},
		}).
		SetSupportedModels([]string{"claude-sonnet"}).
		SetDefaultTestModel("claude-sonnet").
		Save(ctx)
	require.NoError(t, err)

	payload, err := svc.DetectChannelEndpoints(ctx, DetectChannelEndpointsInput{
		ChannelID: objects.GUID{Type: "Channel", ID: ch.ID},
	})
	require.NoError(t, err)

	byFormat := map[string]DetectedChannelEndpoint{}
	for _, ep := range payload.Endpoints {
		byFormat[ep.APIFormat] = ep
	}

	messages := byFormat["anthropic/messages"]
	require.True(t, messages.Supported)
	require.Equal(t, http.StatusBadRequest, messages.StatusCode)

	require.False(t, byFormat["openai/chat_completions"].Supported)
	require.Equal(t, endpointDetectReasonInvalid, byFormat["openai/chat_completions"].Reason)
	require.False(t, byFormat["openai/responses"].Supported)
	require.Equal(t, endpointDetectReasonInvalid, byFormat["openai/responses"].Reason)

	require.Len(t, transport.requests, 1)
	require.True(t, strings.HasSuffix(transport.requests[0], "/messages"))
}

func TestResolveEndpointDetectModel_PrefersRequestThenDefaults(t *testing.T) {
	requested := " request-model "
	entity := &ent.Channel{
		DefaultTestModel: "default-model",
		SupportedModels:  []string{"supported-model"},
	}
	require.Equal(t, "request-model", resolveEndpointDetectModel(entity, &requested))
	require.Equal(t, "default-model", resolveEndpointDetectModel(entity, nil))

	entity.DefaultTestModel = ""
	require.Equal(t, "supported-model", resolveEndpointDetectModel(entity, nil))

	entity.SupportedModels = nil
	require.Equal(t, "", resolveEndpointDetectModel(entity, nil))
}
