// 职责: 验证配置型网关授权的地址解析、路径边界和持久化兼容性。
// 关联文件:
//
//	internal/objects/plugin_network.go
//	internal/objects/plugin.go
package objects

import (
	"encoding/json"
	"regexp"
	"testing"

	"github.com/stretchr/testify/require"
)

func dynamicNetworkManifest(t *testing.T) PluginManifest {
	t.Helper()
	var manifest PluginManifest
	require.NoError(t, json.Unmarshal([]byte(`{"schemaVersion":1,"id":"test.gateway","name":"Gateway","version":"1.0.0","axonhubVersion":"^1.0.0","pluginApiVersion":1,"configSchema":{"type":"object","required":["gateway"],"properties":{"gateway":{"type":"string"}}},"network":[{"originConfig":"gateway","pathRegex":"^/api/(accounts|usage)$"},"https://fixed.example/health"]}`), &manifest))
	require.NoError(t, manifest.Validate())
	return manifest
}

func TestPluginNetworkConfigRoundTripAndSwitch(t *testing.T) {
	manifest := dynamicNetworkManifest(t)
	grants := manifest.NetworkGrants()
	encoded, err := json.Marshal(manifest)
	require.NoError(t, err)
	var restored PluginManifest
	require.NoError(t, json.Unmarshal(encoded, &restored))
	require.NoError(t, restored.Validate())
	require.Equal(t, grants, restored.NetworkGrants())
	for _, origin := range []string{"http://192.168.1.20:8080", "http://[::1]:8090", "https://another.example:8443"} {
		rules, err := restored.ResolveNetworkGrants(grants, map[string]any{"gateway": origin})
		require.NoError(t, err)
		require.Equal(t, "https://fixed.example/health", rules[1])
		pattern := regexp.MustCompile(`\A(?:` + rules[0] + `)\z`)
		require.True(t, pattern.MatchString(origin+"/api/usage"))
		require.False(t, pattern.MatchString("https://other.example/api/usage"))
		require.False(t, pattern.MatchString(origin+"/api/usage/delete"))
		require.False(t, pattern.MatchString(origin+"/api/users"))
	}
	rules, err := restored.ResolveNetworkGrants(grants[1:], nil)
	require.NoError(t, err)
	require.Equal(t, []string{"https://fixed.example/health"}, rules)
	_, err = restored.ResolveNetworkGrants(grants, nil)
	require.Error(t, err)
	require.NoError(t, restored.ValidateNetworkConfig(nil, false))
	require.Error(t, restored.ValidateNetworkConfig(nil, true))
	for _, value := range []string{"http://localhost:8080", "http://192.168.1.20", "https://name:password@example.com", "https://example.com/a", "https://example.com?q=1", "https://example.com#x", "https://example.com|evil", "https://example.com:65536", "https://example.com:", "http://999.1.1.1:8080", "http://127.0.0.1:0", "https://[bad:ipv6]", "", "https://example.com\\foo"} {
		t.Run(value, func(t *testing.T) {
			_, err := NormalizePluginNetworkOrigin(value)
			require.Error(t, err)
		})
	}
	origin, err := NormalizePluginNetworkOrigin(" 192.168.1.20:8080/ ")
	require.NoError(t, err)
	require.Equal(t, "http://192.168.1.20:8080", origin)
}

func TestPluginNetworkConfigRejectsInvalidDeclarations(t *testing.T) {
	for _, rule := range []string{
		`{"originConfig":"gateway"}`, `{"pathRegex":"^/api$"}`, `{"originConfig":"","pathRegex":"^/api$"}`,
		`{"originConfig":"gateway","pathRegex":"^/api$","regex":"^https://.*$"}`,
		`{"originConfig":"missing","pathRegex":"^/api$"}`, `{"originConfig":"gateway","pathRegex":"/api"}`,
		`{"originConfig":"gateway","pathRegex":"^https://.*$"}`,
		`{"originConfig":"gateway","pathRegex":"^/api\\$"}`,
	} {
		t.Run(rule, func(t *testing.T) {
			manifest := dynamicNetworkManifest(t)
			var value PluginNetworkRule
			err := json.Unmarshal([]byte(rule), &value)
			if err == nil {
				manifest.Network = []PluginNetworkRule{value}
				err = manifest.Validate()
			}
			require.Error(t, err)
		})
	}
	manifest := dynamicNetworkManifest(t)
	manifest.ConfigSchema.Required = nil
	require.Error(t, manifest.Validate())
	manifest = dynamicNetworkManifest(t)
	property := manifest.ConfigSchema.Properties["gateway"]
	property.Format = ConfigFormatSecret
	manifest.ConfigSchema.Properties["gateway"] = property
	require.Error(t, manifest.Validate())
}

func TestPluginNetworkConfigPathAlternationCannotChangeOrigin(t *testing.T) {
	manifest := dynamicNetworkManifest(t)
	manifest.Network[0].PathRegex = `^/ok|:9999/escape$`
	require.Error(t, manifest.Validate())
	manifest.Network[0].PathRegex = `^/ok|/health$`
	require.NoError(t, manifest.Validate())
	rules, err := manifest.ResolveNetworkGrants(manifest.NetworkGrants(), map[string]any{"gateway": "https://example.com"})
	require.NoError(t, err)
	pattern := regexp.MustCompile(`\A(?:` + rules[0] + `)\z`)
	require.True(t, pattern.MatchString("https://example.com/ok"))
	require.True(t, pattern.MatchString("https://example.com/health"))
	require.False(t, pattern.MatchString("https://example.com:9999/escape"))
}
