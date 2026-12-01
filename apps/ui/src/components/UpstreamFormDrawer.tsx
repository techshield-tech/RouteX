import { useState, type FormEvent } from 'react'
import { useI18n } from '../i18n/context'
import type { MessageKey } from '../i18n/types'
import { Drawer } from './Drawer'
import { Toggle } from './Toggle'
import { Select } from './Select'
import { Icon } from './Icon'
import type { Upstream, UpstreamDraft, UpstreamScheme } from '../types'

/** What the form hands back on submit — see `UpstreamDraft` for credential semantics. */
export type UpstreamFormValues = UpstreamDraft

interface FormState {
  name: string
  scheme: UpstreamScheme
  host: string
  port: number
  hasAuth: boolean
  authUsername: string
  authPassword: string
}

function emptyValues(): FormState {
  return { name: '', scheme: 'http', host: '', port: 8080, hasAuth: false, authUsername: '', authPassword: '' }
}

// Stored credentials are write-only, so they can't be prefilled — the fields
// start blank and a blank field on an already-authenticated upstream means
// "keep what is saved".
function fromUpstream(u: Upstream): FormState {
  return {
    name: u.name,
    scheme: u.scheme,
    host: u.host,
    port: u.port,
    hasAuth: u.hasAuth,
    authUsername: '',
    authPassword: '',
  }
}

interface UpstreamFormDrawerProps {
  open: boolean
  editingUpstream: Upstream | null
  onClose: () => void
  onSubmit: (values: UpstreamFormValues) => void
}

export function UpstreamFormDrawer({ open, editingUpstream, onClose, onSubmit }: UpstreamFormDrawerProps) {
  const { t } = useI18n()
  return (
    <Drawer
      open={open}
      title={editingUpstream ? t('drawer.upstream.edit.title') : t('drawer.upstream.add.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form="upstream-form" className="btn-primary">
            {editingUpstream ? t('drawer.upstream.submit.edit') : t('drawer.upstream.submit.add')}
          </button>
        </>
      }
    >
      {open ? (
        <UpstreamFormFields key={editingUpstream?.id ?? 'new'} editingUpstream={editingUpstream} onSubmit={onSubmit} />
      ) : null}
    </Drawer>
  )
}

interface UpstreamFormFieldsProps {
  editingUpstream: Upstream | null
  onSubmit: (values: UpstreamFormValues) => void
}

// Mounted only while the drawer is open, and remounted (via the parent's
// `key`) whenever the upstream being edited changes — so its form state
// always starts fresh without needing an effect to reset it.
function UpstreamFormFields({ editingUpstream, onSubmit }: UpstreamFormFieldsProps) {
  const { t } = useI18n()
  const [values, setValues] = useState<FormState>(() =>
    editingUpstream ? fromUpstream(editingUpstream) : emptyValues(),
  )
  const [errors, setErrors] = useState<{
    name?: MessageKey
    host?: MessageKey
    port?: MessageKey
    authUsername?: MessageKey
    authPassword?: MessageKey
  }>({})
  const [showPassword, setShowPassword] = useState(false)
  // Only an upstream that already has credentials stored can keep them by
  // leaving the fields blank; turning auth on for the first time needs both.
  const hasStoredAuth = editingUpstream?.hasAuth ?? false

  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    const nextErrors: typeof errors = {}
    if (values.name.trim() === '') {
      nextErrors.name = 'validate.upstream.name'
    }
    if (values.host.trim() === '') {
      nextErrors.host = 'validate.upstream.host'
    }
    if (!Number.isInteger(values.port) || values.port < 1 || values.port > 65535) {
      nextErrors.port = 'validate.port'
    }
    const username = values.authUsername.trim()
    if (values.hasAuth && !hasStoredAuth) {
      if (username === '') nextErrors.authUsername = 'validate.upstream.authUsername'
      if (values.authPassword === '') nextErrors.authPassword = 'validate.upstream.authPassword'
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }

    const draft: UpstreamFormValues = {
      name: values.name.trim(),
      scheme: values.scheme,
      host: values.host.trim(),
      port: values.port,
      hasAuth: values.hasAuth,
    }
    if (!values.hasAuth) {
      // Switched off: clear whatever was stored so it can't linger unused.
      draft.authUsername = ''
      draft.authPassword = ''
    } else {
      // Blank = omit = server keeps the stored value.
      if (username !== '') draft.authUsername = username
      if (values.authPassword !== '') draft.authPassword = values.authPassword
    }
    onSubmit(draft)
  }

  return (
    <form id="upstream-form" className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
      <div className="flex flex-col gap-1.5">
          <label htmlFor="upstream-name" className="text-12 text-muted">
            {t('drawer.upstream.field.name')}
          </label>
          <input
            id="upstream-name"
            type="text"
            className="field-control"
            value={values.name}
            onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'upstream-name-error' : undefined}
          />
          {errors.name ? (
            <p id="upstream-name-error" className="text-12" style={{ color: 'var(--rx-crit)' }}>
              {t(errors.name)}
            </p>
          ) : null}
        </div>

        <Select
          id="upstream-scheme"
          label={t('drawer.upstream.field.scheme')}
          value={values.scheme}
          onChange={(e) => setValues((v) => ({ ...v, scheme: e.target.value as UpstreamScheme }))}
        >
          <option value="http">http</option>
          <option value="socks5">socks5</option>
        </Select>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="upstream-host" className="text-12 text-muted">
              {t('drawer.upstream.field.host')}
            </label>
            <input
              id="upstream-host"
              type="text"
              className="field-control font-mono"
              value={values.host}
              onChange={(e) => setValues((v) => ({ ...v, host: e.target.value }))}
              aria-invalid={Boolean(errors.host)}
              aria-describedby={errors.host ? 'upstream-host-error' : undefined}
            />
            {errors.host ? (
              <p id="upstream-host-error" className="text-12" style={{ color: 'var(--rx-crit)' }}>
                {t(errors.host)}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="upstream-port" className="text-12 text-muted">
              {t('drawer.upstream.field.port')}
            </label>
            <input
              id="upstream-port"
              type="number"
              min={1}
              max={65535}
              className="field-control font-mono"
              value={values.port}
              onChange={(e) => setValues((v) => ({ ...v, port: Number(e.target.value) }))}
              aria-invalid={Boolean(errors.port)}
              aria-describedby={errors.port ? 'upstream-port-error' : undefined}
            />
            {errors.port ? (
              <p id="upstream-port-error" className="text-12" style={{ color: 'var(--rx-crit)' }}>
                {t(errors.port)}
              </p>
            ) : null}
          </div>
        </div>

      <Toggle
        id="upstream-auth"
        checked={values.hasAuth}
        onChange={(next) => setValues((v) => ({ ...v, hasAuth: next }))}
        label={t('drawer.upstream.field.auth')}
      />

      {values.hasAuth ? (
        <div className="flex flex-col gap-3 rounded border border-line bg-surface-2 p-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="upstream-auth-username" className="text-12 text-muted">
                {t('drawer.upstream.field.authUsername')}
              </label>
              <input
                id="upstream-auth-username"
                type="text"
                autoComplete="off"
                className="field-control"
                value={values.authUsername}
                onChange={(e) => setValues((v) => ({ ...v, authUsername: e.target.value }))}
                aria-invalid={Boolean(errors.authUsername)}
                aria-describedby={errors.authUsername ? 'upstream-auth-username-error' : undefined}
              />
              {errors.authUsername ? (
                <p id="upstream-auth-username-error" className="text-12" style={{ color: 'var(--rx-crit)' }}>
                  {t(errors.authUsername)}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="upstream-auth-password" className="text-12 text-muted">
                {t('drawer.upstream.field.authPassword')}
              </label>
              <div className="relative flex items-center">
                <input
                  id="upstream-auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  className="field-control pr-9"
                  value={values.authPassword}
                  onChange={(e) => setValues((v) => ({ ...v, authPassword: e.target.value }))}
                  aria-invalid={Boolean(errors.authPassword)}
                  aria-describedby={errors.authPassword ? 'upstream-auth-password-error' : undefined}
                />
                <button
                  type="button"
                  className="icon-btn absolute right-1"
                  style={{ width: 22, height: 22 }}
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={t(showPassword ? 'drawer.upstream.field.hidePassword' : 'drawer.upstream.field.showPassword')}
                >
                  <Icon name={showPassword ? 'eye-off' : 'eye'} />
                </button>
              </div>
              {errors.authPassword ? (
                <p id="upstream-auth-password-error" className="text-12" style={{ color: 'var(--rx-crit)' }}>
                  {t(errors.authPassword)}
                </p>
              ) : null}
            </div>
          </div>
          {hasStoredAuth ? <p className="text-12 text-muted">{t('drawer.upstream.field.authKeepHint')}</p> : null}
        </div>
      ) : null}
    </form>
  )
}
