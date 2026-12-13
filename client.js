/**
 * 浏览器半侧：单文件工厂（无构建步骤，DSH 直接加载本文件）。
 * 在「设置 > Server酱通知」页提供两个可视化设置项：
 *   1. Server酱 Max SendKey（Token）——经宿主存入 DSH 凭据存储，永不回显明文；
 *   2. 通知标题前缀/后缀——经宿主设置服务写回插件配置。
 * 状态经宿主路由 /serverchan-notify/* 取；宿主半侧见 lib/index.js 的
 * createSettingsRouteHandler。
 * @module dsh-serverchan-max-notify/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-serverchan-max-notify',
  factory(require) {
    const React = require('react');
    const { useEffect, useState } = React;
    const h = React.createElement;

    /** 路由前缀：带文档挂载前缀，子路径部署下相对地址才对。 */
    const ROUTE = (() => {
      let prefix = '';
      try {
        const url = new URL(document.baseURI);
        if (url.protocol === 'http:' || url.protocol === 'https:') prefix = url.pathname.replace(/\/+$/, '');
      } catch {
        prefix = '';
      }
      return prefix + '/serverchan-notify';
    })();

    /** 统一 JSON 请求；失败抛带中文文案的错。 */
    async function api(path, init) {
      const res = await fetch(ROUTE + path, init);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message ?? `请求失败（${res.status}）`);
      return body;
    }

    /** 样式：主题令牌取 --dsw-alias-*，类名前缀 scn- 防与宿主冲突；组件卸载随 <style> 移除。 */
    const CSS_TEXT = `
.scn-input{flex:1 1 240px;max-width:440px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 9px;font-size:13px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.scn-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.scn-btn{border:1px solid transparent;background:var(--dsw-alias-brand-primary);color:#fff;border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer}
.scn-btn:disabled{opacity:.55;cursor:default}
.scn-btn-ghost{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer}
.scn-btn-ghost:disabled{opacity:.55;cursor:default}
.scn-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.scn-label{flex:0 0 122px;font-weight:600}
.scn-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.scn-ok{color:var(--dsw-alias-state-success-primary)}
.scn-err{color:var(--dsw-alias-state-error-primary)}
`;

    /** 设置页：Token（SendKey）与标题前缀/后缀。 */
    function SettingsSection() {
      const [loaded, setLoaded] = useState(false);
      const [tokenInfo, setTokenInfo] = useState({ configured: false });
      const [tokenValue, setTokenValue] = useState('');
      const [clearArmed, setClearArmed] = useState(false);
      const [prefix, setPrefix] = useState('');
      const [suffix, setSuffix] = useState('');
      const [message, setMessage] = useState('');
      const [messageOk, setMessageOk] = useState(true);
      const [busy, setBusy] = useState('');

      const show = (text, ok = true) => {
        setMessage(text);
        setMessageOk(ok);
      };

      const reload = async () => {
        const cfg = await api('/config', { cache: 'no-store' });
        if (cfg && typeof cfg === 'object') {
          if (cfg.token && typeof cfg.token === 'object') setTokenInfo(cfg.token);
          if (typeof cfg.titlePrefix === 'string') setPrefix(cfg.titlePrefix);
          if (typeof cfg.titleSuffix === 'string') setSuffix(cfg.titleSuffix);
        }
        setLoaded(true);
      };

      useEffect(() => {
        let cancelled = false;
        reload().catch(() => {
          if (!cancelled) show('读取设置失败：宿主未连通（请确认插件已启用，必要时重启 DSH 后重试）', false);
        });
        return () => {
          cancelled = true;
        };
        // reload 每次渲染重建，只在挂载时拉一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      const run = async (kind, action, successText) => {
        setBusy(kind);
        show('');
        try {
          await action();
          show(successText);
        } catch (error) {
          show(error instanceof Error ? error.message : String(error), false);
        } finally {
          setBusy('');
        }
      };

      const saveToken = () =>
        run(
          'token',
          async () => {
            const value = tokenValue.trim();
            if (!value) throw new Error('请先填写 Token；如需清除已保存的 Token，请点「清除已存 Token」');
            const res = await api('/token', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ value }),
            });
            setTokenValue('');
            setClearArmed(false);
            if (res && typeof res === 'object' && res.token) setTokenInfo(res.token);
          },
          'Token 已保存，即时生效（无需重启）',
        );

      const clearToken = () =>
        run(
          'clear',
          async () => {
            const res = await api('/token', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ value: '' }),
            });
            setClearArmed(false);
            if (res && typeof res === 'object' && res.token) setTokenInfo(res.token);
          },
          '已清除设置页保存的 Token；若环境变量或密钥文件里还有 SendKey，通知仍会使用它',
        );

      const saveTitle = () =>
        run(
          'title',
          async () => {
            await api('/title', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ titlePrefix: prefix, titleSuffix: suffix }),
            });
          },
          '标题设置已保存，插件配置自动重载后生效',
        );

      const sendTest = () =>
        run(
          'test',
          async () => {
            await api('/test', { method: 'POST' });
          },
          '测试通知已发送，请查看手机 SCMax App',
        );

      const rowStyle = { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 };
      const tokenStatus = !loaded
        ? '读取中…'
        : tokenInfo.configured
          ? `当前 Token：已配置（来源：${tokenInfo.source || '凭据存储'}${tokenInfo.masked ? `，${tokenInfo.masked}` : ''}）`
          : '当前 Token：未配置';

      return h(
        'div',
        { style: { padding: '4px 2px', maxWidth: 640 } },
        h('style', null, CSS_TEXT),
        h('div', { style: rowStyle },
          h('span', { className: 'scn-label' }, 'Server酱 Token'),
          h('span', { role: 'status' }, tokenStatus),
        ),
        h('div', { style: rowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-token' }, 'SendKey'),
          h('input', {
            id: 'scn-token',
            className: 'scn-input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            value: tokenValue,
            placeholder: tokenInfo.configured
              ? '留空不修改；填写新 Token 则替换'
              : 'scx-<uid>-<24 位 base62>',
            onChange: (event) => setTokenValue(event.currentTarget.value),
          }),
          h('button', { className: 'scn-btn', type: 'button', disabled: busy !== '', onClick: () => void saveToken() },
            busy === 'token' ? '保存中…' : '保存 Token'),
          tokenInfo.configured
            ? h(
                'button',
                {
                  className: 'scn-btn-ghost' + (clearArmed ? ' scn-btn-danger' : ''),
                  type: 'button',
                  disabled: busy !== '',
                  onClick: () => {
                    if (!clearArmed) {
                      setClearArmed(true);
                    } else {
                      void clearToken();
                    }
                  },
                },
                clearArmed ? '再次点击确认清除' : '清除已存 Token',
              )
            : null,
        ),
        h('div', { style: rowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-prefix' }, '标题前缀'),
          h('input', {
            id: 'scn-prefix',
            className: 'scn-input',
            type: 'text',
            value: prefix,
            maxLength: 64,
            placeholder: '如 [家用机]（留空不加）',
            onChange: (event) => setPrefix(event.currentTarget.value),
          }),
        ),
        h('div', { style: rowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-suffix' }, '标题后缀'),
          h('input', {
            id: 'scn-suffix',
            className: 'scn-input',
            type: 'text',
            value: suffix,
            maxLength: 64,
            placeholder: '如 @办公室（留空不加）',
            onChange: (event) => setSuffix(event.currentTarget.value),
          }),
          h('button', { className: 'scn-btn', type: 'button', disabled: busy !== '', onClick: () => void saveTitle() },
            busy === 'title' ? '保存中…' : '保存标题设置'),
          h('button', { className: 'scn-btn-ghost', type: 'button', disabled: busy !== '', onClick: () => void sendTest() },
            busy === 'test' ? '发送中…' : '发送测试通知'),
        ),
        message !== ''
          ? h('div', { role: 'status', className: messageOk ? 'scn-ok' : 'scn-err', style: { marginBottom: 12, fontSize: 13 } }, message)
          : null,
        h('p', { className: 'scn-hint', style: { margin: 0 } },
          '说明：Token 存在 DSH 凭据存储中，不写入配置文件、不会出现在通知或日志里；保存后即时生效，无需重启。' +
          '标题前缀/后缀经 DSH 设置服务写回插件配置（等价于 profile 配置文件里的 titlePrefix/titleSuffix），保存时插件会自动重载一次配置。' +
          '也可以继续用环境变量 SERVERCHAN_SENDKEY 或密钥文件 ~/.dsh/secrets/serverchan_sendkey 配置，两者并存时以此处保存的 Token 优先。'),
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', function* () {
          yield ctx.slots.register(
            { name: 'settings.section', id: 'serverchan-max-notify', order: 40, label: () => 'Server酱通知' },
            SettingsSection,
          );
        });
      },
    };
  },
});
