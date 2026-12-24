package biz

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/samber/lo"

	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/ent/channel"
	"github.com/looplj/axonhub/internal/log"
	"github.com/looplj/axonhub/internal/objects"
	"github.com/looplj/axonhub/llm"
	"github.com/looplj/axonhub/llm/httpclient"
	"github.com/looplj/axonhub/llm/transformer/gemini"
)

// detectableEndpointAPIFormats is the base set probed for all channels.
var detectableEndpointAPIFormats = []string{
	llm.APIFormatOpenAIChatCompletion.String(),
	llm.APIFormatOpenAIResponse.String(),
	llm.APIFormatAnthropicMessage.String(),
}

// endpointDetectTimeout bounds each upstream probe so a slow or hanging
// provider cannot stall the whole detection request.
const endpointDetectTimeout = 20 * time.Second

// Detection outcome reasons. They are stable values consumed by the frontend
// to explain why a protocol was or was not marked as supported.
const (
	endpointDetectReasonSupported   = "supported"
	endpointDetectReasonNotFound    = "not_found"
	endpointDetectReasonAuthError   = "auth_error"
	endpointDetectReasonRateLimited = "rate_limited"
	endpointDetectReasonServerError = "server_error"
	endpointDetectReasonUnreachable = "unreachable"
	endpointDetectReasonInvalid     = "invalid_request"
)

// DetectChannelEndpointsInput is the input for automatic endpoint detection.
type DetectChannelEndpointsInput struct {
	ChannelID objects.GUID `json:"channelID"`
	// Model optionally pins the model used for the probe. When empty the
	// channel default test model (or first supported model) is used.
	Model *string `json:"model,omitempty"`
}

// DetectedChannelEndpoint reports the detection outcome for a single protocol.
type DetectedChannelEndpoint struct {
	APIFormat  string `json:"apiFormat"`
	Supported  bool   `json:"supported"`
	StatusCode int    `json:"statusCode"`
	Reason     string `json:"reason"`
}

// DetectChannelEndpointsPayload is the result of automatic endpoint detection.
type DetectChannelEndpointsPayload struct {
	Endpoints []DetectedChannelEndpoint `json:"endpoints"`
}

// DetectChannelEndpoints checks relay protocols without mutating the channel.
// OpenAI multiprotocol channels can also opt in to Gemini Contents.
func (svc *ChannelService) DetectChannelEndpoints(
	ctx context.Context,
	input DetectChannelEndpointsInput,
) (*DetectChannelEndpointsPayload, error) {
	entity, err := svc.entFromContext(ctx).Channel.Get(ctx, input.ChannelID.ID)
	if err != nil {
		return nil, fmt.Errorf("channel not found: %w", err)
	}

	ch, err := svc.buildChannelWithOutbounds(entity)
	if err != nil {
		// A malformed custom endpoint must not abort detection: fall back to the
		// primary transformer and probe the remaining formats generically.
		log.Warn(ctx, "endpoint detection: failed to build channel outbounds, falling back to primary",
			log.String("channel", entity.Name),
			log.Cause(err))

		ch, err = svc.buildChannelWithTransformer(entity)
		if err != nil {
			return nil, fmt.Errorf("failed to build channel %s: %w", entity.Name, err)
		}

		ch.Outbounds = nil
	}

	model := resolveEndpointDetectModel(entity, input.Model)

	formats := detectableEndpointAPIFormats
	if entity.Type == channel.TypeOpenaiMultiprotocol {
		formats = append(slices.Clone(formats), llm.APIFormatGeminiContents.String())
	}

	results := make([]DetectedChannelEndpoint, len(formats))
	var wg sync.WaitGroup

	for i, apiFormat := range formats {
		wg.Add(1)

		go func(index int, format string) {
			defer wg.Done()
			defer func() {
				if recovered := recover(); recovered != nil {
					log.Error(ctx, "endpoint detection panicked",
						log.String("channel", entity.Name),
						log.String("api_format", format),
						log.Any("panic", recovered))
					results[index] = DetectedChannelEndpoint{
						APIFormat: format,
						Reason:    endpointDetectReasonInvalid,
					}
				}
			}()

			probeModel := model
			if format == llm.APIFormatGeminiContents.String() {
				probeModel = resolveGeminiEndpointDetectModel(entity, input.Model)
				if probeModel == "" {
					results[index] = DetectedChannelEndpoint{APIFormat: format, Reason: endpointDetectReasonInvalid}
					return
				}
			}
			results[index] = svc.detectChannelEndpoint(ctx, entity, ch, format, probeModel)
		}(i, apiFormat)
	}

	wg.Wait()

	return &DetectChannelEndpointsPayload{Endpoints: results}, nil
}

// detectChannelEndpoint probes a single api_format and classifies the result.
// Gemini requires a successful native response before suggesting an endpoint.
func (svc *ChannelService) detectChannelEndpoint(
	ctx context.Context,
	entity *ent.Channel,
	ch *Channel,
	apiFormat string,
	model string,
) DetectedChannelEndpoint {
	result := DetectedChannelEndpoint{
		APIFormat: apiFormat,
		Reason:    endpointDetectReasonUnreachable,
	}

	// Reuse the outbound the channel already has for this format when present:
	// it carries the channel type's real platform, auth scheme, base URL and
	// path. Only fall back to a generic transformer for formats the channel does
	// not expose yet, which is exactly what detection is trying to discover.
	outbound := ch.Outbounds[apiFormat]
	if outbound == nil {
		var err error

		outbound, err = svc.buildNonDefaultEndpointOutbound(entity, ch, objects.ChannelEndpoint{APIFormat: apiFormat})
		if err != nil {
			log.Debug(ctx, "endpoint detection: cannot build outbound",
				log.String("channel", entity.Name),
				log.String("api_format", apiFormat),
				log.Cause(err))
			result.Reason = endpointDetectReasonInvalid

			return result
		}
	}

	probeCtx, cancel := context.WithTimeout(ctx, endpointDetectTimeout)
	defer cancel()

	httpReq, err := outbound.TransformRequest(probeCtx, buildEndpointDetectRequest(model))
	if err != nil {
		log.Debug(ctx, "endpoint detection: cannot build request",
			log.String("channel", entity.Name),
			log.String("api_format", apiFormat),
			log.Cause(err))
		result.Reason = endpointDetectReasonInvalid

		return result
	}

	resp, err := ch.HTTPClient.Do(probeCtx, httpReq)
	strictGemini := apiFormat == llm.APIFormatGeminiContents.String()
	if err == nil {
		result.StatusCode = resp.StatusCode
		if strictGemini {
			var body gemini.GenerateContentResponse
			if resp.StatusCode < 200 || resp.StatusCode >= 300 || json.Unmarshal(resp.Body, &body) != nil ||
				!lo.ContainsBy(body.Candidates, func(candidate *gemini.Candidate) bool {
					return candidate != nil && (candidate.FinishReason != "" || (candidate.Content != nil && len(candidate.Content.Parts) > 0))
				}) {
				result.Reason = endpointDetectReasonInvalid
				return result
			}
		}
		result.Supported = true
		result.Reason = endpointDetectReasonSupported

		return result
	}

	var httpErr *httpclient.Error
	if !errors.As(err, &httpErr) {
		log.Debug(ctx, "endpoint detection: transport error",
			log.String("channel", entity.Name),
			log.String("api_format", apiFormat),
			log.Cause(err))

		return result
	}

	result.StatusCode = httpErr.StatusCode

	switch {
	case httpErr.StatusCode == http.StatusNotFound || httpErr.StatusCode == http.StatusMethodNotAllowed:
		result.Reason = endpointDetectReasonNotFound
	case httpErr.StatusCode == http.StatusUnauthorized || httpErr.StatusCode == http.StatusForbidden:
		result.Reason = endpointDetectReasonAuthError
	case httpErr.StatusCode == http.StatusTooManyRequests:
		result.Supported = !strictGemini
		result.Reason = endpointDetectReasonRateLimited
	case httpErr.StatusCode >= http.StatusInternalServerError:
		result.Reason = endpointDetectReasonServerError
	case strictGemini:
		result.Reason = endpointDetectReasonInvalid
	default:
		// Any other client error (400/422/...) means the route exists and the
		// upstream rejected the probe payload, so the protocol is available.
		result.Supported = true
		result.Reason = endpointDetectReasonSupported
	}

	return result
}

// buildEndpointDetectRequest builds a minimal, cheap probe request. The model is
// always sent even when empty so upstreams that validate the field still reply
// with a route-level 4xx instead of a routing 404.
func buildEndpointDetectRequest(model string) *llm.Request {
	return &llm.Request{
		Model:               model,
		Messages:            []llm.Message{{Role: "user", Content: llm.MessageContent{Content: lo.ToPtr("ping")}}},
		MaxCompletionTokens: lo.ToPtr(int64(1)),
		Stream:              lo.ToPtr(false),
	}
}

func resolveGeminiEndpointDetectModel(entity *ent.Channel, requested *string) string {
	if requested != nil {
		if model := strings.TrimSpace(*requested); model != "" {
			return model
		}
	}

	isGeminiModel := func(model string) bool {
		name := strings.ToLower(model[strings.LastIndex(model, "/")+1:])
		return strings.HasPrefix(name, "gemini-")
	}
	if model := strings.TrimSpace(entity.DefaultTestModel); isGeminiModel(model) {
		return model
	}
	for _, model := range entity.SupportedModels {
		if model = strings.TrimSpace(model); isGeminiModel(model) {
			return model
		}
	}
	return ""
}

// resolveEndpointDetectModel picks the model used for probing, preferring an
// explicit request, then the channel default test model, then the first
// supported model.
func resolveEndpointDetectModel(entity *ent.Channel, requested *string) string {
	if requested != nil {
		if model := strings.TrimSpace(*requested); model != "" {
			return model
		}
	}

	if model := strings.TrimSpace(entity.DefaultTestModel); model != "" {
		return model
	}

	for _, model := range entity.SupportedModels {
		if trimmed := strings.TrimSpace(model); trimmed != "" {
			return trimmed
		}
	}

	return ""
}
