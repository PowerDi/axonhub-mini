// 职责: 将插件已授权的配置型网络规则解析为当前网关地址的访问范围。
// 关联文件:
//
//	internal/objects/plugin.go
//	internal/server/plugin/manager.go
//	internal/server/plugin/invoke.go
//	internal/server/gql/plugin_fetch.go
//
// 注意事项:
//
//	授权标识保存配置字段名与路径，不保存具体网关；解析只使用宿主保存的配置。
//	地址按字面量转义后与完整路径匹配，配置值不能注入正则或扩大接口范围。
package objects

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var pluginOriginHost = regexp.MustCompile(`^[a-zA-Z0-9.-]+$`)

func (m *PluginManifest) validateNetworkOriginField(field string) error {
	if m.ConfigSchema == nil {
		return errors.New("originConfig must reference a required string config property")
	}
	property, ok := m.ConfigSchema.Properties[field]
	if !ok || property.Type != ConfigTypeString || property.IsSecret() || !slices.Contains(m.ConfigSchema.Required, field) {
		return errors.New("originConfig must reference a required, non-secret string config property")
	}
	if property.Default != nil {
		value, ok := property.Default.(string)
		if !ok {
			return errors.New("originConfig default must be a gateway origin")
		}
		if _, err := NormalizePluginNetworkOrigin(value); err != nil {
			return fmt.Errorf("originConfig %q has an invalid default", field)
		}
	}
	return nil
}

// HasConfigNetwork reports whether saving settings can change outbound destinations.
func (m *PluginManifest) HasConfigNetwork() bool {
	for _, rule := range m.Network {
		if rule.OriginConfig != "" {
			return true
		}
	}
	return false
}

// NormalizePluginNetworkOrigin accepts an HTTPS origin or HTTP literal IP:port.
// A bare IP:port uses HTTP. Paths, credentials, query and fragments are rejected.
func NormalizePluginNetworkOrigin(value string) (string, error) {
	value = strings.TrimRight(strings.TrimSpace(value), "/")
	if value == "" || len(value) > 1024 || strings.ContainsAny(value, "\\?# \t\r\n") {
		return "", errors.New("invalid gateway origin")
	}
	if !strings.Contains(value, "://") {
		value = "http://" + value
	}
	parsed, err := url.Parse(value)
	if err != nil || !PluginNetworkSchemeAllowed(parsed) || parsed.Hostname() == "" || parsed.User != nil || parsed.Path != "" || parsed.Opaque != "" {
		return "", errors.New("gateway must be an HTTPS origin or HTTP IP:port")
	}
	if port := parsed.Port(); port != "" {
		number, err := strconv.Atoi(port)
		if err != nil || number < 1 || number > 65535 {
			return "", errors.New("invalid gateway port")
		}
	} else if strings.HasSuffix(parsed.Host, ":") {
		return "", errors.New("invalid gateway port")
	}
	if strings.Contains(parsed.Hostname(), ":") {
		if net.ParseIP(parsed.Hostname()) == nil {
			return "", errors.New("invalid gateway IP")
		}
	} else if !pluginOriginHost.MatchString(parsed.Hostname()) {
		return "", errors.New("invalid gateway host")
	}
	return parsed.Scheme + "://" + parsed.Host, nil
}

func (m *PluginManifest) networkOrigin(rule PluginNetworkRule, config map[string]any) (string, error) {
	value, ok := config[rule.OriginConfig]
	if !ok && m.ConfigSchema != nil {
		value = m.ConfigSchema.Properties[rule.OriginConfig].Default
	}
	text, ok := value.(string)
	if !ok || strings.TrimSpace(text) == "" {
		return "", fmt.Errorf("config field %q: gateway address is required", rule.OriginConfig)
	}
	origin, err := NormalizePluginNetworkOrigin(text)
	if err != nil {
		return "", fmt.Errorf("config field %q: expected an HTTPS origin or HTTP IP:port without credentials or a path", rule.OriginConfig)
	}
	return origin, nil
}

// ValidateNetworkConfig permits omitted origins only while a plugin is disabled.
func (m *PluginManifest) ValidateNetworkConfig(config map[string]any, required bool) error {
	for _, rule := range m.Network {
		if rule.OriginConfig == "" {
			continue
		}
		value, exists := config[rule.OriginConfig]
		if !required && (!exists || value == "") {
			continue
		}
		if _, err := m.networkOrigin(rule, config); err != nil {
			return err
		}
	}
	return nil
}

// ResolveNetworkGrants expands only explicitly granted manifest rules. Keep the
// original grant tokens in storage so a config update never requires repackaging.
func (m *PluginManifest) ResolveNetworkGrants(granted []string, config map[string]any) ([]string, error) {
	resolved := make([]string, 0, len(granted))
	for _, rule := range m.Network {
		if !slices.Contains(granted, rule.Grant()) {
			continue
		}
		if rule.OriginConfig == "" {
			resolved = append(resolved, rule.Grant())
			continue
		}
		origin, err := m.networkOrigin(rule, config)
		if err != nil {
			return nil, err
		}
		// Group the whole path expression, including any alternative branch.
		resolved = append(resolved, "^"+regexp.QuoteMeta(origin)+"(?:"+strings.TrimSuffix(strings.TrimPrefix(rule.PathRegex, "^"), "$")+")$")
	}
	return resolved, nil
}
