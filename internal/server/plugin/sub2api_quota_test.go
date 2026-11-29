// 职责: 在真实插件运行时验证 Sub2API 额度采集、手动重置和重复提交保护。
// 关联文件:
//
//	plugins/community/sub2api-quota/plugin.js
//	internal/server/plugin/tasks.go
//	internal/server/plugin/outbound.go
package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/looplj/axonhub/internal/contexts"
	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/log"
	"github.com/stretchr/testify/require"
)

type quotaRoundTripper func(*http.Request) (*http.Response, error)

func (fn quotaRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestSub2APIQuotaRuntime(t *testing.T) {
	manager := newTestManager(t, newPluginDB(t))
	ctx := contexts.WithUser(pluginCtx(), &ent.User{ID: 1, IsOwner: true})
	packed, _, err := PackDirectory(filepath.Join("..", "..", "..", "plugins", "community", "sub2api-quota"))
	require.NoError(t, err)
	installed, err := manager.Install(ctx, packed, nil, nil)
	require.NoError(t, err)
	id := installed.Plugin.ID
	require.NoError(t, manager.UpdateSettings(ctx, id, 100, map[string]any{
		"gateway": "http://127.0.0.1:8080", "adminKey": "private-admin-key", "enableReset": true,
	}))
	require.NoError(t, manager.Enable(ctx, id, nil, installed.Plugin.Manifest.NetworkGrants()))
	var resets atomic.Int32
	var target atomic.Value
	target.Store("127.0.0.1:8080")
	manager.SetOutboundTransport(quotaRoundTripper(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "private-admin-key", r.Header.Get("x-api-key"))
		require.Equal(t, target.Load(), r.URL.Host)
		var data string
		switch r.URL.Path {
		case "/api/v1/admin/accounts":
			data = `{"items":[{"id":7,"name":"Test account","platform":"openai","type":"oauth","credentials":{"secret":"must-not-persist"}}],"pages":1}`
		case "/api/v1/admin/accounts/7":
			data = `{"id":7,"name":"Test account","platform":"openai","type":"oauth"}`
		case "/api/v1/admin/accounts/usage/batch":
			data = `{"usage":{"7":{"five_hour":{"utilization":25},"seven_day":{"utilization":60}}},"errors":{}}`
		case "/api/v1/admin/accounts/7/usage":
			data = `{"five_hour":{"utilization":25,"window_stats":{"tokens":1234,"requests":5}},"seven_day":{"utilization":60,"window_stats":{"tokens":9876,"requests":20}}}`
		case "/api/v1/admin/openai/accounts/7/quota":
			data = `{"rate_limit_reset_credits":{"available_count":2}}`
		case "/api/v1/admin/openai/accounts/7/reset-quota":
			require.Equal(t, "POST", r.Method)
			resets.Add(1)
			data = `{"windows_reset":2,"code":"ok"}`
		default:
			return nil, fmt.Errorf("unexpected request %s", r.URL.Path)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{"code":0,"data":` + data + `}`))}, nil
	}))
	run, err := manager.RunTaskWithInput(ctx, id, "sync", json.RawMessage(`{"action":"refresh","requestId":"refresh_1234567890"}`))
	require.NoError(t, err)
	require.Equal(t, "succeeded", run.Status)
	entry, err := manager.KVGet(ctx, "local.sub2api-quota", id, "", "quota.snapshot.v1")
	require.NoError(t, err)
	require.Contains(t, entry.Value, `"remaining":75`)
	require.Contains(t, entry.Value, `"tokens":1234`)
	require.Contains(t, entry.Value, `"tokens":9876`)
	require.NotContains(t, entry.Value, "must-not-persist")
	require.NotContains(t, entry.Value, "private-admin-key")
	input := json.RawMessage(fmt.Sprintf(`{"action":"reset","gateway":"http://127.0.0.1:8080","accountId":7,"operationId":"operation_1234567890","requestId":"request_1234567890","confirmedAt":%d}`, time.Now().UnixMilli()))
	for range 2 {
		run, err = manager.RunTaskWithInput(ctx, id, "sync", input)
		require.NoError(t, err)
		require.Equal(t, "succeeded", run.Status)
	}
	require.Equal(t, int32(1), resets.Load())
	entry, err = manager.KVGet(ctx, "local.sub2api-quota", id, "", "reset.operation.operation_1234567890")
	require.NoError(t, err)
	require.Contains(t, entry.Value, `"status":"succeeded"`)
	// The exact same installed package and grant tokens work after a settings-only change.
	require.NoError(t, manager.UpdateSettings(ctx, id, 100, map[string]any{
		"gateway": "192.168.1.21:9090", "adminKey": SecretMask, "enableReset": true,
	}))
	target.Store("192.168.1.21:9090")
	// A reset confirmed in the old page must fail before any request to the new gateway.
	run, err = manager.RunTaskWithInput(ctx, id, "sync", input)
	require.NoError(t, err)
	require.Equal(t, "failed", run.Status)
	require.Equal(t, int32(1), resets.Load())
	run, err = manager.RunTaskWithInput(ctx, id, "sync", json.RawMessage(`{"action":"refresh","requestId":"refresh_new_gateway"}`))
	require.NoError(t, err)
	require.Equal(t, "succeeded", run.Status)
	entry, err = manager.KVGet(ctx, "local.sub2api-quota", id, "", "quota.snapshot.v1")
	require.NoError(t, err)
	require.Contains(t, entry.Value, `"gateway":"http://192.168.1.21:9090"`)
	input = json.RawMessage(fmt.Sprintf(`{"action":"reset","gateway":"http://192.168.1.21:9090","accountId":7,"operationId":"new_gateway_operation","requestId":"new_gateway_request","confirmedAt":%d}`, time.Now().UnixMilli()))
	run, err = manager.RunTaskWithInput(ctx, id, "sync", input)
	require.NoError(t, err)
	require.Equal(t, "succeeded", run.Status)
	require.Equal(t, int32(2), resets.Load())
	require.Equal(t, installed.Plugin.PackageSha256, manager.Current().ByID(id).PackageSHA256)
	_, err = manager.RunTaskWithInput(context.Background(), id, "sync", json.RawMessage(`[]`))
	require.Error(t, err)
}

func TestPageTaskLeaseCoversLongOperation(t *testing.T) {
	db := newPluginDB(t)
	manager := newTestManager(t, db)
	peer := newTestManager(t, db)
	ctx := pluginCtx()
	installed := installUI(t, manager, uiZip(t, func(_ *testing.T, manifest map[string]any) {
		manifest["id"] = "local.page-task-lease"
		manifest["network"] = []string{"https://upstream.example/reset"}
		manifest["tasks"] = map[string]any{"sync": map[string]any{"schedule": map[string]any{"cron": "* * * * *"}}}
	}, map[string]string{
		"ui/page.html": "<html></html>",
		"plugin.js":    `export async function onTask(ctx) { await ctx.fetch("https://upstream.example/reset"); }`,
	}))
	require.NoError(t, manager.Enable(ctx, installed.ID, nil, []string{"https://upstream.example/reset"}))
	require.NoError(t, peer.ForceRefresh(ctx))
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	t.Cleanup(func() { once.Do(func() { close(release) }) })
	manager.SetOutboundTransport(quotaRoundTripper(func(r *http.Request) (*http.Response, error) {
		close(started)
		select {
		case <-release:
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("ok"))}, nil
	}))
	done := make(chan error, 1)
	go func() {
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Error(ctx, "page task test panicked", log.Any("panic", recovered))
				done <- fmt.Errorf("panic: %v", recovered)
			}
		}()
		_, err := manager.RunTaskWithInput(ctx, installed.ID, "sync", json.RawMessage(`{}`))
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("task did not start")
	}
	// An old one-minute lease would allow another instance to consume a reset
	// while the first request was still waiting for its upstream response.
	_, err := peer.claimTask(ctx, installed.ID, "sync", nil, time.Now().Add(65*time.Second))
	require.ErrorIs(t, err, ErrTaskBusy)
	once.Do(func() { close(release) })
	select {
	case err := <-done:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("task did not finish")
	}
}
