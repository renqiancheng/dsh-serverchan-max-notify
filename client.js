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

    /** 统一 JSON 请求；10 秒超时，失败抛带中文文案的错（含 HTTP 状态）。 */
    async function api(path, init) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      let res;
      try {
        res = await fetch(ROUTE + path, { credentials: 'same-origin', signal: controller.signal, ...(init ?? {}) });
      } catch (error) {
        if (error?.name === 'AbortError') throw new Error('请求超时（10 秒）：宿主长时间无响应');
        throw error;
      } finally {
        clearTimeout(timer);
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const serverMessage = body?.error?.message;
        throw new Error(serverMessage ? `${serverMessage}（HTTP ${res.status}）` : `请求失败（HTTP ${res.status}）`);
      }
      return body;
    }

    /** 样式：主题令牌取 --dsw-alias-*，类名前缀 scn- 防与宿主冲突；组件卸载随 <style> 移除。 */
    const CSS_TEXT = `
.scn-input{flex:1 1 240px;min-width:0;max-width:440px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 9px;font-size:13px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.scn-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.scn-btn{border:1px solid transparent;background:var(--dsw-alias-brand-primary);color:#fff;border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer;white-space:nowrap;flex-shrink:0}
.scn-btn:disabled{opacity:.55;cursor:default}
.scn-btn:focus-visible,.scn-btn-ghost:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.scn-btn-ghost{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 14px;font-size:13px;cursor:pointer;white-space:nowrap;flex-shrink:0}
.scn-btn-ghost:disabled{opacity:.55;cursor:default}
.scn-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.scn-label{flex:0 0 122px;font-weight:600;font-size:13px}
.scn-status{font-size:13px;color:var(--dsw-alias-label-primary)}
.scn-hint{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6}
.scn-ok{color:var(--dsw-alias-state-success-primary)}
.scn-err{color:var(--dsw-alias-state-error-primary)}
`;

    /** 设置页：Token（SendKey）与标题前缀/后缀。 */
    function SettingsSection() {
      // Three distinct states: a failed load is NOT "unconfigured" — the
      // current Token/title state is simply unknown until a load succeeds,
      // and actions stay disabled so empty defaults can't wipe saved config.
      const [loadState, setLoadState] = useState('loading'); // loading | ready | error
      const [loadError, setLoadError] = useState('');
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

      const loadSettings = async () => {
        const cfg = await api('/config', { cache: 'no-store' });
        if (cfg && typeof cfg === 'object') {
          if (cfg.token && typeof cfg.token === 'object') setTokenInfo(cfg.token);
          if (typeof cfg.titlePrefix === 'string') setPrefix(cfg.titlePrefix);
          if (typeof cfg.titleSuffix === 'string') setSuffix(cfg.titleSuffix);
        }
      };

      const errorDetail = (error) => (error instanceof Error && error.message ? error.message : String(error));

      const settleLoad = () =>
        loadSettings()
          .then(() => {
            setLoadState('ready');
            setLoadError('');
          })
          .catch((error) => {
            setLoadState('error');
            setLoadError(errorDetail(error));
          });

      const retryLoad = () => {
        setLoadState('loading');
        setLoadError('');
        void settleLoad();
      };

      useEffect(() => {
        let cancelled = false;
        // Guard both outcomes: a late success/failure after unmount must
        // not set state on a dead component; the error itself lands in the
        // persistent load-error banner (not the transient action message).
        loadSettings()
          .then(() => {
            if (!cancelled) {
              setLoadState('ready');
              setLoadError('');
            }
          })
          .catch((error) => {
            if (!cancelled) {
              setLoadState('error');
              setLoadError(errorDetail(error));
            }
          });
        return () => {
          cancelled = true;
        };
        // loadSettings 每次渲染重建，只在挂载时拉一次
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
            if (!value) throw new Error('请先填写 Key；如需清除已保存的 Key，请点「清除已存 Key」');
            const res = await api('/token', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ value }),
            });
            setTokenValue('');
            setClearArmed(false);
            if (res && typeof res === 'object' && res.token) setTokenInfo(res.token);
          },
          'Key 已保存，即时生效（无需重启）',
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
          '已清除设置页保存的 Key；若环境变量或密钥文件里还有 Key，通知仍会使用它',
        );

      const savePrefix = () =>
        run(
          'prefix',
          async () => {
            const res = await api('/title', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ titlePrefix: prefix }),
            });
            if (res && typeof res === 'object' && typeof res.titlePrefix === 'string') {
              setPrefix(res.titlePrefix);
            }
          },
          '标题前缀已保存，即时生效（无需重启）',
        );

      const saveSuffix = () =>
        run(
          'suffix',
          async () => {
            const res = await api('/title', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ titleSuffix: suffix }),
            });
            if (res && typeof res === 'object' && typeof res.titleSuffix === 'string') {
              setSuffix(res.titleSuffix);
            }
          },
          '标题后缀已保存，即时生效（无需重启）',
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
      // Input + action rows stay on a single line so the save button always
      // sits directly behind its input.
      const inlineRowStyle = { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'nowrap', marginBottom: 14 };
      const ready = loadState === 'ready';
      const tokenStatus =
        loadState === 'loading'
          ? '读取中…'
          : loadState === 'error'
            ? '当前 Key：读取失败（状态未知）'
            : tokenInfo.configured
              ? `当前 Key：已配置（来源：${tokenInfo.source || '凭据存储'}${tokenInfo.masked ? `，${tokenInfo.masked}` : ''}）`
              : '当前 Key：未配置';

      return h(
        'div',
        { style: { padding: '4px 2px', maxWidth: 640, fontSize: 13 } },
        h('style', null, CSS_TEXT),
        loadState === 'error'
          ? h(
              'div',
              {
                role: 'alert',
                className: 'scn-err',
                style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14, fontSize: 13 },
              },
              `读取设置失败：${loadError}（请确认插件已在「设置 > 插件」中启用；刚安装/升级后可先点重试，必要时重启 DSH）`,
              h(
                'button',
                { className: 'scn-btn-ghost', type: 'button', disabled: busy !== '', onClick: () => retryLoad() },
                '重试读取',
              ),
            )
          : null,
        h('div', { style: rowStyle },
          h('span', { className: 'scn-label' }, 'Server酱 Key'),
          h('span', { role: 'status', className: 'scn-status' }, tokenStatus),
        ),
        h('div', { style: inlineRowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-token' }, 'Key'),
          h('input', {
            id: 'scn-token',
            className: 'scn-input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            disabled: !ready,
            value: tokenValue,
            placeholder:
              loadState === 'error'
                ? '读取失败：未知是否已配置，请先重试读取'
                : tokenInfo.configured
                  ? '留空不修改；填写新 Key 则替换'
                  : 'scx-<uid>-<24 位 base62>',
            onChange: (event) => setTokenValue(event.currentTarget.value),
          }),
          h('button', { className: 'scn-btn', type: 'button', disabled: busy !== '' || !ready, onClick: () => void saveToken() },
            busy === 'token' ? '保存中…' : '保存 Key'),
          tokenInfo.configured
            ? h(
                'button',
                {
                  className: 'scn-btn-ghost' + (clearArmed ? ' scn-btn-danger' : ''),
                  type: 'button',
                  disabled: busy !== '' || !ready,
                  onClick: () => {
                    if (!clearArmed) {
                      setClearArmed(true);
                    } else {
                      void clearToken();
                    }
                  },
                },
                clearArmed ? '再次点击确认清除' : '清除已存 Key',
              )
            : null,
        ),
        h('div', { style: inlineRowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-prefix' }, '标题前缀'),
          h('input', {
            id: 'scn-prefix',
            className: 'scn-input',
            type: 'text',
            disabled: !ready,
            value: prefix,
            maxLength: 64,
            placeholder: '如 [家用机]（留空不加）',
            onChange: (event) => setPrefix(event.currentTarget.value),
          }),
          h('button', { className: 'scn-btn', type: 'button', disabled: busy !== '' || !ready, onClick: () => void savePrefix() },
            busy === 'prefix' ? '保存中…' : '保存前缀'),
        ),
        h('div', { style: inlineRowStyle },
          h('label', { className: 'scn-label', htmlFor: 'scn-suffix' }, '标题后缀'),
          h('input', {
            id: 'scn-suffix',
            className: 'scn-input',
            type: 'text',
            disabled: !ready,
            value: suffix,
            maxLength: 64,
            placeholder: '如 @办公室（留空不加）',
            onChange: (event) => setSuffix(event.currentTarget.value),
          }),
          h('button', { className: 'scn-btn', type: 'button', disabled: busy !== '' || !ready, onClick: () => void saveSuffix() },
            busy === 'suffix' ? '保存中…' : '保存后缀'),
        ),
        h('div', { style: rowStyle },
          h('span', { className: 'scn-label' }, '测试通知'),
          h('button', { className: 'scn-btn-ghost', type: 'button', disabled: busy !== '' || !ready, onClick: () => void sendTest() },
            busy === 'test' ? '发送中…' : '发送测试通知'),
        ),
        message !== ''
          ? h('div', { role: 'status', className: messageOk ? 'scn-ok' : 'scn-err', style: { marginBottom: 12, fontSize: 13 } }, message)
          : null,
        h('p', { className: 'scn-hint', style: { margin: 0 } },
          '说明：Key 存在 DSH 凭据存储中，不写入配置文件、不会出现在通知或日志里；保存后即时生效，无需重启。' +
          '标题前缀/后缀经 DSH 设置服务写回插件配置（等价于 profile 配置文件里的 titlePrefix/titleSuffix），可分别独立保存，保存后即时生效，无需重启。' +
          '也可以继续用环境变量 SERVERCHAN_SENDKEY 或密钥文件 ~/.dsh/secrets/serverchan_sendkey 配置，两者并存时以此处保存的 Key 优先。'),
      );
    }

    /**
     * 设置导航小图标（铃铛）：经 settings.section.icon 插槽按 id 匹配渲染，
     * 宿主按 size 传参、颜色随导航行状态（currentColor 与内置图标一致）。
     * 不注册时外壳回退到领域无关的默认齿轮字形——这正是此前显示齿轮的原因。
     */
    function SectionIcon(props) {
      const size = typeof props?.size === 'number' && props.size > 0 ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 36 36',
          fill: 'currentColor',
          'aria-hidden': true,
          focusable: false,
          style: { display: 'block' },
        },
        h('circle', { cx: 18, cy: 7.2, r: 2.1 }),
        h('path', {
          d: 'M18 9.5C13.6 9.5 11 13 11 17.8V22C11 23.6 9.7 25 8.2 26.2H27.8C26.3 25 25 23.6 25 22V17.8C25 13 22.4 9.5 18 9.5Z',
        }),
        h('circle', { cx: 18, cy: 29.2, r: 2.4 }),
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
        try {
          ctx.slots.inject('settings.section.icon', function* () {
            yield ctx.slots.register(
              { name: 'settings.section.icon', id: 'serverchan-max-notify', order: 40, label: () => 'Server酱通知' },
              SectionIcon,
            );
          });
        } catch {
          // Older hosts without this slot keep the section (default glyph).
        }
      },
    };
  },
});
