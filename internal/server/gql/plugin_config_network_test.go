// 职责: 验证插件页面出站权限随 Owner 保存的网关配置切换。
// 关联文件:
//
//	internal/server/gql/plugin_fetch.go
//	internal/objects/plugin_network.go
//	internal/server/plugin/manager.go
//
// 注意事项:
//
//	同一安装与授权规则更换地址无需上传新包；页面提交的额外配置不能改变目标。
package gql

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/looplj/axonhub/internal/contexts"
	"github.com/looplj/axonhub/internal/ent"
	"github.com/looplj/axonhub/internal/ent/user"
	"github.com/stretchr/testify/require"
)

func TestPluginFetchConfigGatewayChangesWithoutReinstall(t *testing.T) {
	fx := newPluginEndpointFixture(t, "plugin_config_network")
	ownerCtx := contexts.WithUser(fx.setupCtx, &ent.User{ID: 1, IsOwner: true})
	serverA := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "gateway-a") }))
	defer serverA.Close()
	serverB := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "gateway-b") }))
	defer serverB.Close()
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	for name, content := range map[string]string{
		"manifest.json": `{"schemaVersion":1,"id":"local.config-network","name":"Gateway","version":"1.0.0","axonhubVersion":"^1.0.0","pluginApiVersion":1,"configSchema":{"type":"object","required":["gateway"],"properties":{"gateway":{"type":"string"}}},"network":[{"originConfig":"gateway","pathRegex":"^/api/(quota|reset)$"}],"ui":{"pages":[{"key":"main","entry":"ui/index.html","title":"Gateway"}]}}`,
		"ui/index.html": "<html>Gateway</html>",
	} {
		file, err := archive.Create(name)
		require.NoError(t, err)
		_, err = io.WriteString(file, content)
		require.NoError(t, err)
	}
	require.NoError(t, archive.Close())
	installed, err := fx.manager.Install(fx.setupCtx, buf.Bytes(), nil, nil)
	require.NoError(t, err)
	id := installed.Plugin.ID
	grants := installed.Plugin.Manifest.NetworkGrants()
	require.Error(t, fx.manager.Enable(fx.setupCtx, id, nil, grants), "gateway is required before enabling")
	for _, target := range []string{serverA.URL, serverB.URL} {
		query := fmt.Sprintf(`mutation { updatePluginSettings(id:"gid://axonhub/Plugin/%d",priority:100,config:{gateway:%q}){id config} }`, id, target)
		code, payload, raw := fx.postAdmin(fx.ownerToken, query)
		require.Equal(t, http.StatusOK, code, raw)
		require.NotContains(t, payload, "errors", raw)
		if target == serverA.URL {
			require.NoError(t, fx.manager.Enable(fx.setupCtx, id, nil, grants))
		}
		code, payload, raw = fx.postFetch(fx.ownerToken, "local.config-network", map[string]any{"url": target + "/api/quota"}, "")
		require.Equal(t, http.StatusOK, code, raw)
		want := "gateway-a"
		if target == serverB.URL {
			want = "gateway-b"
		}
		require.Equal(t, want, payload["body"])
		code, _, raw = fx.postFetch(fx.ownerToken, "local.config-network", map[string]any{"url": target + "/api/delete"}, "")
		require.Equal(t, http.StatusForbidden, code, raw)
	}
	code, _, raw := fx.postFetch(fx.ownerToken, "local.config-network", map[string]any{"url": serverA.URL + "/api/quota", "config": map[string]string{"gateway": serverA.URL}}, "")
	require.Equal(t, http.StatusForbidden, code, raw)
	require.Equal(t, installed.Plugin.PackageSha256, fx.manager.Current().ByID(id).PackageSHA256)
	require.Equal(t, grants, fx.manager.Current().ByID(id).GrantedNetwork)
	for _, invalid := range []string{"http://localhost:8080", serverA.URL + "/path", "https://user:secret@example.com"} {
		err := fx.manager.UpdateSettings(ownerCtx, id, 100, map[string]any{"gateway": invalid})
		require.Error(t, err)
		require.NotContains(t, err.Error(), "secret")
	}
	// A user with write_plugins still cannot redirect an installed plugin's saved credentials.
	writer := fx.db.User.Query().Where(user.FirstNameEQ("Writer")).OnlyX(fx.setupCtx)
	require.NoError(t, fx.db.User.UpdateOneID(writer.ID).SetScopes([]string{"write_plugins"}).Exec(fx.setupCtx))
	query := fmt.Sprintf(`mutation { updatePluginSettings(id:"gid://axonhub/Plugin/%d",priority:100,config:{gateway:%q}){id} }`, id, serverA.URL)
	_, payload, raw := fx.postAdmin(fx.writerToken, query)
	require.Equal(t, "FORBIDDEN", graphqlErrorCode(t, payload), raw)
	require.Equal(t, serverB.URL, fx.manager.Current().ByID(id).Config["gateway"])
	require.NoError(t, fx.manager.Enable(fx.setupCtx, id, nil, nil))
	code, _, raw = fx.postFetch(fx.ownerToken, "local.config-network", map[string]any{"url": serverB.URL + "/api/quota"}, "")
	require.Equal(t, http.StatusForbidden, code, raw)
}
