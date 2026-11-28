// 职责: 允许 Owner 从插件页面执行本插件已声明的任务并传入操作参数。
// 关联文件:
//
//	internal/server/plugin/tasks.go
//	internal/server/gql/graphql.go
//	internal/server/routes.go
//	frontend/src/features/plugins/components/plugin-frame.tsx
//
// 注意事项:
//
//	页面关闭不会取消已确认的操作；任务仍受执行时限、停用取消和数据库租约约束。
//	任务输入不写入执行历史，插件应自行保存不含凭证的操作结果。
package gql

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/looplj/axonhub/internal/server/plugin"
)

const PluginTaskActionTimeout = plugin.PageTaskTimeout + 5*time.Second

type pluginTaskActionHandler struct{ manager *plugin.Manager }

func newPluginTaskActionHandler(manager *plugin.Manager) http.Handler {
	return &pluginTaskActionHandler{manager: manager}
}

func (h *pluginTaskActionHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if _, err := loggedInPluginUser(r.Context()); err != nil {
		writeFetchCode(w, http.StatusUnauthorized, "UNAUTHENTICATED", "authentication required")
		return
	}
	if err := requirePluginOwner(r.Context()); err != nil {
		writeFetchCode(w, http.StatusForbidden, "FORBIDDEN", "only an Owner may run plugin tasks")
		return
	}
	prefix, id, found := strings.Cut(strings.TrimSuffix(r.URL.Path, "/run-task"), "/plugins/")
	if !found || prefix == "" || !strings.HasSuffix(r.URL.Path, "/run-task") || strings.Contains(id, "/") {
		writeFetchCode(w, http.StatusNotFound, "NOT_FOUND", "plugin not found")
		return
	}
	row := activePluginUI(h.manager, id)
	if row == nil {
		writeFetchCode(w, http.StatusNotFound, "NOT_FOUND", "plugin not found")
		return
	}
	payload, err := io.ReadAll(io.LimitReader(r.Body, (17<<10)+1))
	if err != nil || len(payload) > 17<<10 {
		writeFetchCode(w, http.StatusBadRequest, "INVALID_ARGUMENT", "task request exceeds 17 KiB")
		return
	}
	var body struct {
		Key   string          `json:"key"`
		Input json.RawMessage `json:"input"`
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&body) != nil || decoder.Decode(new(any)) != io.EOF {
		writeFetchCode(w, http.StatusBadRequest, "INVALID_ARGUMENT", "invalid task request")
		return
	}
	if _, ok := row.Manifest.Tasks[body.Key]; !ok {
		writeFetchCode(w, http.StatusNotFound, "NOT_FOUND", "task is not declared by this plugin")
		return
	}
	if len(body.Input) == 0 {
		body.Input = json.RawMessage(`{}`)
	}
	trimmed := bytes.TrimSpace(body.Input)
	if len(trimmed) > 16<<10 || len(trimmed) == 0 || trimmed[0] != '{' || !json.Valid(trimmed) {
		writeFetchCode(w, http.StatusBadRequest, "INVALID_ARGUMENT", "input must be a JSON object of at most 16 KiB")
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), PluginTaskActionTimeout)
	defer cancel()
	run, err := h.manager.RunTaskWithInput(ctx, row.ID, body.Key, trimmed)
	if errors.Is(err, plugin.ErrTaskBusy) {
		writeFetchCode(w, http.StatusConflict, "INVALID_STATE", "task is already running")
		return
	}
	if err != nil || run == nil {
		writeFetchCode(w, http.StatusConflict, "INVALID_STATE", "task could not run; check its execution history")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"id": run.ID, "status": run.Status})
}
