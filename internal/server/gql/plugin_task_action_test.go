// 职责: 验证插件页面任务接口的 Owner 鉴权、声明范围和参数校验。
// 关联文件:
//
//	internal/server/gql/plugin_task_action.go
//	internal/server/gql/plugin_endpoint_test.go
//	internal/server/plugin/tasks.go
package gql

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPluginPageTaskOwnerAndInputs(t *testing.T) {
	fx := newPluginEndpointFixture(t, "plugin_page_task")
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	for name, value := range map[string]string{
		"manifest.json": `{"schemaVersion":1,"id":"local.page-task","name":"Task","version":"1.0.0","axonhubVersion":"^1.0.0","pluginApiVersion":1,"tasks":{"sync":{"schedule":{"cron":"*/5 * * * *"}}},"ui":{"pages":[{"key":"main","entry":"ui/index.html","title":"Task"}]}}`,
		"plugin.js":     `export function onTask(ctx, run) { ctx.kv.set("received", JSON.stringify(run.input)); }`,
		"ui/index.html": "<html>Task</html>",
	} {
		file, err := archive.Create(name)
		require.NoError(t, err)
		_, err = io.WriteString(file, value)
		require.NoError(t, err)
	}
	require.NoError(t, archive.Close())
	installed, err := fx.manager.Install(fx.setupCtx, buf.Bytes(), nil, nil)
	require.NoError(t, err)
	require.NoError(t, fx.manager.Enable(fx.setupCtx, installed.Plugin.ID, nil, nil))
	post := func(token, id, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/admin/plugins/"+id+"/run-task", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		fx.engine.ServeHTTP(rec, req)
		return rec
	}
	body := `{"key":"sync","input":{"action":"refresh","accountId":7}}`
	for _, token := range []string{"", fx.readerToken, fx.writerToken, fx.serviceAccount} {
		rec := post(token, "local.page-task", body)
		require.Contains(t, []int{http.StatusUnauthorized, http.StatusForbidden}, rec.Code, rec.Body.String())
	}
	for _, body := range []string{`{"key":"sync","input":[]}`, `{"key":"sync","input":{}} {}`, `{"key":"sync","input":{},"installationId":123}`} {
		rec := post(fx.ownerToken, "local.page-task", body)
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	}
	require.Equal(t, http.StatusNotFound, post(fx.ownerToken, "local.page-task", `{"key":"undeclared"}`).Code)
	require.Equal(t, http.StatusNotFound, post(fx.ownerToken, pluginPagelessID, body).Code)
	rec := post(fx.ownerToken, "local.page-task", body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var result map[string]any
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &result))
	require.Equal(t, "succeeded", result["status"])
	entry, err := fx.manager.KVGet(fx.setupCtx, "local.page-task", installed.Plugin.ID, "", "received")
	require.NoError(t, err)
	require.JSONEq(t, `{"action":"refresh","accountId":7}`, entry.Value)
	require.NoError(t, fx.manager.Disable(fx.setupCtx, installed.Plugin.ID))
	require.Equal(t, http.StatusNotFound, post(fx.ownerToken, "local.page-task", body).Code)
}
