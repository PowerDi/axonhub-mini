// 职责: 验证静态网关授权升级为配置型授权时保留设置并要求确认新增授权。
// 关联文件:
//
//	internal/server/plugin/manager.go
//	internal/server/plugin/manifest.go
//	internal/objects/plugin_network.go
package plugin

import (
	"testing"

	"github.com/looplj/axonhub/internal/contexts"
	"github.com/looplj/axonhub/internal/ent"
	"github.com/stretchr/testify/require"
)

func TestManagerConfigNetworkUpgradePreservesSettings(t *testing.T) {
	manager := newTestManager(t, newPluginDB(t))
	ctx := contexts.WithUser(pluginCtx(), &ent.User{ID: 1, IsOwner: true})
	const original = "http://192.168.1.20:8080/api/quota"
	makePackage := func(dynamic bool) []byte {
		return uiZip(t, func(_ *testing.T, manifest map[string]any) {
			manifest["configSchema"] = map[string]any{
				"type": "object", "required": []string{"gateway", "adminKey"},
				"properties": map[string]any{
					"gateway":  map[string]any{"type": "string"},
					"adminKey": map[string]any{"type": "string", "format": "secret"},
				},
			}
			manifest["network"] = []any{original}
			if dynamic {
				manifest["version"] = "1.1.0"
				manifest["network"] = []any{map[string]any{"originConfig": "gateway", "pathRegex": "^/api/quota$"}}
			}
		}, nil)
	}
	installed, err := manager.Install(ctx, makePackage(false), nil, nil)
	require.NoError(t, err)
	id := installed.Plugin.ID
	config := map[string]any{"gateway": "192.168.1.20:8080", "adminKey": "saved-admin-key"}
	require.NoError(t, manager.UpdateSettings(ctx, id, 100, config))
	require.NoError(t, manager.Enable(ctx, id, nil, []string{original}))

	next := makePackage(true)
	preview, err := manager.Install(ctx, next, nil, nil)
	require.NoError(t, err)
	require.NotNil(t, preview.Preview)
	require.Len(t, preview.Preview.Network, 1)
	require.Contains(t, preview.Preview.Network[0], `"originConfig":"gateway"`)
	require.Equal(t, "1.0.0", manager.Current().ByID(id).Version)
	require.Equal(t, []string{original}, manager.Current().ByID(id).GrantedNetwork)

	grants := preview.Preview.Network
	upgraded, err := manager.Install(ctx, next, nil, &grants)
	require.NoError(t, err)
	require.Nil(t, upgraded.Preview)
	require.True(t, upgraded.Plugin.Enabled)
	current := manager.Current().ByID(id)
	require.Equal(t, "1.1.0", current.Version)
	require.Equal(t, config, current.Config)
	require.Equal(t, grants, current.GrantedNetwork)
	require.NoError(t, manager.UpdateSettings(ctx, id, 100, map[string]any{
		"gateway": "192.168.1.21:9090", "adminKey": SecretMask,
	}))
	current = manager.Current().ByID(id)
	require.Equal(t, "saved-admin-key", current.Config["adminKey"])
	require.Equal(t, grants, current.GrantedNetwork)
	require.Equal(t, upgraded.Plugin.PackageSha256, current.PackageSHA256)
}
