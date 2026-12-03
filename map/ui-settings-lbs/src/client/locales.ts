/** LBS key pool settings section copy; zh and en ship with this plugin. */

/** Chinese copy for the LBS key pool settings section. */
const zh = {
  'nav': 'LBS 服务',
  'title': 'LBS 服务密钥',
  'description': '为每家供应商维护多个密钥、查看各自状态，并选择调用时如何在密钥之间分配请求。密钥写入本地凭据存储，从不回显。',
  'apiKeyHint.tianditu': '天地图服务密钥（tk）：底图 WMTS、路网分析与在线搜索共用。',
  'apiKeyHint.tiandituSdk': '天地图浏览器端 SDK 密钥：仅前端路网 SDK 通道使用。',
  'apiKeyHint.amap': '高德开放平台 Web 服务密钥。',
  'apiKeyHint.baidu': '百度地图开放平台密钥。',
  'apiKeyHint.tencent': '腾讯位置服务密钥。',
  'apiKeyHint.mapbox': 'Mapbox access token。',
  'clear': '清除',
  'save': '保存',
  'saving': '保存中…',
  'saveFailed': '保存未生效，请重试',
  'unavailable': '此部署未提供凭据服务。',
  'readOnly': '此部署的凭据服务只读。',
  'configured': '已配置',
  'notConfigured': '未配置',
  'active': '当前使用',
  'standby': '待命',
  'healthy': '正常',
  'cooling': '冷却中',
  'disabled': '已停用',
  'enabled': '已启用',
  'writable': '可写',
  'readOnlyKey': '只读',
  'vendor.tianditu': '天地图',
  'vendor.tiandituSdk': '天地图 SDK',
  'vendor.amap': '高德地图',
  'vendor.baidu': '百度地图',
  'vendor.tencent': '腾讯位置',
  'vendor.mapbox': 'Mapbox',
  'mode.label': '使用模式',
  'mode.round-robin': '轮换',
  'mode.priority': '按次序',
  'mode.random': '随机',
  'mode.hint.round-robin': '每次调用依次使用下一个可用密钥，平摊配额。',
  'mode.hint.priority': '始终优先使用排在前面的可用密钥，前面的不可用时才后退。',
  'mode.hint.random': '每次调用在可用密钥中随机选取。',
  'addKey': '添加密钥',
  'removeKey': '移除密钥',
  'moveUp': '上移',
  'moveDown': '下移',
  'enableLabel': '启用此密钥',
  'keyLabel': '密钥',
  'keyReference': '凭据引用',
  'useCount': '调用次数',
  'lastUsed': '最近使用',
  'neverUsed': '尚未使用',
  'configuredSummary': '已配置',
  'maxKeys': '已达每家密钥数上限',
  'removeLast': '至少保留一个密钥',
  'poolReadOnly': '此部署未提供密钥池设置，仅显示原有单密钥。',
  'structureFailed': '密钥池修改未生效，请重试',
  'rowFailed': '此密钥的写入被拒绝，请重试',
  'legacyMode': '单密钥',
  'intro': '填入各 LBS 提供商的 API 密钥即可使用其地图影像与空间分析服务。',
  'edit': '编辑',
  'apply': '应用',
  'applying': '应用中…',
  'cancel': '取消',
  'add': '添加密钥',
  'addHint': '为同一家供应商添加备用密钥，密钥写入本地凭据存储，从不回显。',
  'remove': '移除',
  'deleteTitle': '移除密钥',
  'deleteDescription': '确定移除该密钥吗？已保存的凭据也会一并清除。',
  'deleteDescriptionWithCredential': '该密钥已保存凭据。移除会同时清除凭据，且不可恢复。',
  'deleteConfirm': '移除密钥',
  'deleting': '移除中…',
  'savedVendor': '密钥已保存。',
  'keyReveal': '显示密钥',
  'keyHide': '隐藏密钥',
  'keyPlaceholder': '输入 API 密钥',
  'keyPlaceholderSaved': '已保存，输入新值可替换',
  'credentialConfigured': '已配置',
  'credentialMissing': '未配置',
  'customized': '已自定义',
  'readOnlyNotice': '此部署的凭据服务只读，密钥不可编辑。',
  'loadFailed': '设置加载失败。',
  'retry': '重试',
  'conflict': '密钥池已在别处更新，请重试。',
  'deleteFailure': '移除失败，请重试。',
  'setupTitle': '添加第一个密钥',
  'setupHint': '给任意一家 LBS 供应商填入密钥即可开始使用其服务。',
  'apiKeyLabel': 'API 密钥',
} as const

/** Keys the LBS section translates. */
export type LbsSettingsLocaleKey = keyof typeof zh

/** English copy for the LBS key pool settings section. */
const en: Record<LbsSettingsLocaleKey, string> = {
  'nav': 'LBS services',
  'title': 'LBS service keys',
  'description': 'Maintain multiple keys per vendor, review each key’s status, and choose how requests are distributed across them. Keys persist to the local credential store and are never echoed back.',
  'apiKeyHint.tianditu': 'Tianditu service key (tk): shared by the basemap WMTS tiles, road-network analysis, and online search.',
  'apiKeyHint.tiandituSdk': 'Tianditu browser-end SDK key: used only by the front-end road-network SDK lane.',
  'apiKeyHint.amap': 'AMap Web-service key.',
  'apiKeyHint.baidu': 'Baidu Maps open-platform key.',
  'apiKeyHint.tencent': 'Tencent Location Service key.',
  'apiKeyHint.mapbox': 'Mapbox access token.',
  'clear': 'Clear',
  'save': 'Save',
  'saving': 'Saving…',
  'saveFailed': 'Save did not land; please retry',
  'unavailable': 'This deployment exposes no credential service.',
  'readOnly': 'This deployment exposes a read-only credential service.',
  'configured': 'Configured',
  'notConfigured': 'Not configured',
  'active': 'Active',
  'standby': 'Standby',
  'healthy': 'Healthy',
  'cooling': 'Cooling down',
  'disabled': 'Disabled',
  'enabled': 'Enabled',
  'writable': 'Writable',
  'readOnlyKey': 'Read only',
  'vendor.tianditu': 'Tianditu',
  'vendor.tiandituSdk': 'Tianditu SDK',
  'vendor.amap': 'AMap',
  'vendor.baidu': 'Baidu Maps',
  'vendor.tencent': 'Tencent Location',
  'vendor.mapbox': 'Mapbox',
  'mode.label': 'Usage mode',
  'mode.round-robin': 'Round robin',
  'mode.priority': 'In order',
  'mode.random': 'Random',
  'mode.hint.round-robin': 'Each call uses the next available key, spreading quota evenly.',
  'mode.hint.priority': 'Always prefer the earliest available key and fall back only when it cannot serve.',
  'mode.hint.random': 'Pick uniformly among available keys on each call.',
  'addKey': 'Add key',
  'removeKey': 'Remove key',
  'moveUp': 'Move up',
  'moveDown': 'Move down',
  'enableLabel': 'Enable this key',
  'keyLabel': 'Key',
  'keyReference': 'Credential reference',
  'useCount': 'Uses',
  'lastUsed': 'Last used',
  'neverUsed': 'Never used',
  'configuredSummary': 'configured',
  'maxKeys': 'Per-vendor key limit reached',
  'removeLast': 'Keep at least one key',
  'poolReadOnly': 'This deployment exposes no key pool settings; showing the legacy single key.',
  'structureFailed': 'The key pool change did not land; please retry',
  'rowFailed': 'This key’s write was rejected; please retry',
  'legacyMode': 'Single key',
  'intro': 'Add an API key for any LBS provider to use its map imagery and spatial analysis services.',
  'edit': 'Edit',
  'apply': 'Apply',
  'applying': 'Applying…',
  'cancel': 'Cancel',
  'add': 'Add key',
  'addHint': 'Add a fallback key for the same vendor. Keys persist to the local credential store and are never echoed back.',
  'remove': 'Remove',
  'deleteTitle': 'Remove key',
  'deleteDescription': 'Remove this key? Its stored credential is cleared as well.',
  'deleteDescriptionWithCredential': 'This key has a stored credential. Removing it clears the credential permanently.',
  'deleteConfirm': 'Remove key',
  'deleting': 'Removing…',
  'savedVendor': 'Key saved.',
  'keyReveal': 'Reveal key',
  'keyHide': 'Hide key',
  'keyPlaceholder': 'Enter API key',
  'keyPlaceholderSaved': 'Saved — enter a new value to replace',
  'credentialConfigured': 'Configured',
  'credentialMissing': 'Missing',
  'customized': 'Customized',
  'readOnlyNotice': 'This deployment exposes a read-only credential service; keys cannot be edited.',
  'loadFailed': 'The settings failed to load.',
  'retry': 'Retry',
  'conflict': 'The key pool changed elsewhere; please retry.',
  'deleteFailure': 'Removal failed; please retry.',
  'setupTitle': 'Add your first key',
  'setupHint': 'Enter a key for any LBS provider to start using its services.',
  'apiKeyLabel': 'API key',
}

/** Localized copy for one key status. */
export { zh, en }

/**
 * Typed locale key for one usage mode.
 * @param mode - LBS selection strategy.
 * @returns the matching locale dictionary key.
 */
export function modeLabelKey(mode: 'round-robin' | 'priority' | 'random'): LbsSettingsLocaleKey {
  return `mode.${mode}`
}

/**
 * Typed locale key for one usage mode's hint.
 * @param mode - LBS selection strategy.
 * @returns the matching hint dictionary key.
 */
export function modeHintKey(mode: 'round-robin' | 'priority' | 'random'): LbsSettingsLocaleKey {
  return `mode.hint.${mode}`
}

/**
 * Typed locale key for one vendor's label.
 * @param vendorId - stable LBS vendor identifier.
 * @returns the matching vendor label dictionary key.
 */
export function vendorLabelKey(vendorId: 'tianditu' | 'tiandituSdk' | 'amap' | 'baidu' | 'tencent' | 'mapbox'): LbsSettingsLocaleKey {
  return `vendor.${vendorId}`
}

/**
 * Typed locale key for one vendor's hint.
 * @param vendorId - stable LBS vendor identifier.
 * @returns the matching vendor hint dictionary key.
 */
export function vendorHintKey(vendorId: 'tianditu' | 'tiandituSdk' | 'amap' | 'baidu' | 'tencent' | 'mapbox'): LbsSettingsLocaleKey {
  return `apiKeyHint.${vendorId}`
}
