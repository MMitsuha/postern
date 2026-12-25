import type { Host } from '../../shared/schema'
import { terminalFonts } from '../../shared/terminal-fonts'
import { Field } from './ui'

type Options = Pick<Host, 'proxy' | 'environment'>
export function RoutingFields({
  value,
  patch,
  disabled = [],
  group = false
}: {
  value: Options
  patch: (value: Options) => void
  disabled?: Host['inherit']
  group?: boolean
}) {
  const p = value.proxy,
    locked = disabled.includes('proxy')
  return (
    <>
      <Field label={group ? '默认前置代理' : '前置代理'} hint="仅在最外层跳板设置。代理密码仅在连接时询问。">
        <select
          value={p?.kind ?? ''}
          disabled={locked}
          onChange={(e) =>
            patch({
              proxy: e.target.value
                ? {
                    kind: e.target.value as 'http' | 'socks5',
                    address: p?.address ?? '127.0.0.1',
                    port: p?.port ?? (e.target.value === 'http' ? 8080 : 1080),
                    user: p?.user ?? ''
                  }
                : undefined
            })
          }
        >
          <option value="">{group ? '沿用上级' : '不使用代理'}</option>
          <option value="http">HTTP CONNECT</option>
          <option value="socks5">SOCKS5</option>
        </select>
      </Field>
      {p && (
        <div className="form-grid">
          <Field label="代理地址">
            <input
              disabled={locked}
              required
              value={p.address}
              onChange={(e) => patch({ proxy: { ...p, address: e.target.value } })}
            />
          </Field>
          <Field label="代理端口">
            <input
              disabled={locked}
              required
              type="number"
              min={1}
              max={65535}
              value={p.port}
              onChange={(e) => patch({ proxy: { ...p, port: Number(e.target.value) } })}
            />
          </Field>
          <Field label="代理用户名（可选）">
            <input
              disabled={locked}
              value={p.user}
              onChange={(e) => patch({ proxy: { ...p, user: e.target.value } })}
            />
          </Field>
        </div>
      )}
      <Field
        label={group ? '默认环境变量' : '环境变量'}
        hint="每行 NAME=value。仅发送到目标 SSH Shell，需服务器 AcceptEnv 允许。本机明文保存，请勿填入凭据。"
      >
        <textarea
          className="mono"
          rows={3}
          maxLength={8192}
          value={value.environment ?? ''}
          disabled={disabled.includes('environment')}
          placeholder="LANG=en_US.UTF-8"
          onChange={(e) => patch({ environment: e.target.value || undefined })}
        />
      </Field>
    </>
  )
}

export function AppearanceFields({
  value = {},
  save
}: {
  value?: Host['appearance']
  save: (value: Host['appearance']) => void
}) {
  const colors = value.terminalColors ?? { foreground: '#e5e7eb', background: '#171923', cursor: '#22d3ee' }
  function patch(changes: Host['appearance']) {
    const next = { ...value, ...changes }
    if (next.terminalTheme !== 'custom') delete next.terminalColors
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined))
    save(Object.keys(clean).length ? clean : undefined)
  }
  return (
    <details className="tool-section">
      <summary>此主机的终端外观</summary>
      <div className="form-grid">
        <Field label="终端主题">
          <select
            value={value.terminalTheme ?? ''}
            onChange={(e) =>
              patch({
                terminalTheme: (e.target.value || undefined) as typeof value.terminalTheme,
                terminalColors: colors
              })
            }
          >
            <option value="">跟随偏好设置</option>
            <option value="paper">纸面</option>
            <option value="ink">墨色</option>
            <option value="custom">自定义</option>
          </select>
        </Field>
        <Field label="终端字体">
          <select
            value={value.fontFamily ?? ''}
            onChange={(e) => patch({ fontFamily: (e.target.value || undefined) as typeof value.fontFamily })}
          >
            <option value="">跟随偏好设置</option>
            {Object.entries(terminalFonts).map(([k, f]) => (
              <option key={k} value={k}>
                {f.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="终端字号">
          <select
            value={value.fontSize ?? ''}
            onChange={(e) => patch({ fontSize: Number(e.target.value) || undefined })}
          >
            <option value="">跟随偏好设置</option>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i}>{11 + i}</option>
            ))}
          </select>
        </Field>
        {value.terminalTheme === 'custom' &&
          (['foreground', 'background', 'cursor'] as const).map((key, i) => (
            <Field label={['文字', '背景', '光标'][i]} key={key}>
              <input
                type="color"
                value={colors[key]}
                onChange={(e) => patch({ terminalColors: { ...colors, [key]: e.target.value } })}
              />
            </Field>
          ))}
      </div>
    </details>
  )
}
