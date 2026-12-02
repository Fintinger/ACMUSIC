<template>
  <el-dialog
      :visible="visible"
      title="桌面歌词"
      width="560px"
      append-to-body
      custom-class="dlg-lyric"
      @update:visible="$emit('update:visible', $event)"
  >
    <div class="dlg-body">
      <p class="dlg-lead">
        优先推荐<b>本机组件</b>：透明、置顶、鼠标穿透，功能完整。不想安装的话，
        也可以用<b>浏览器置顶窗</b>，免安装但只有基础置顶。组件需要先配对，配对码在组件设置里。
      </p>

      <div class="dlg-status" :class="'is-' + state">
        <span class="dot"></span>
        <span class="txt">{{ statusText }}</span>
        <button type="button" class="retry" @click="probe">重新检测</button>
      </div>

      <div class="dlg-methods">
        <section class="method is-recommended">
          <header>
            <span class="badge">推荐 · 完整功能</span>
            <h3>本机组件</h3>
          </header>
          <p class="method-desc">透明、置顶、鼠标穿透、锁定、托盘、播放器样式；只支持 Windows 10 1809+。</p>
          <p class="method-note">安装版支持自动更新；也可用绿色 zip，解压即用</p>
          <a class="method-btn is-primary" :href="installerUrl" target="_blank" rel="noopener noreferrer">
            <BaseIcon name="download" :size="15"/> 下载安装版
          </a>
          <a class="method-zip" :href="downloadUrl" target="_blank" rel="noopener noreferrer">绿色版 zip</a>
          <a class="method-zip" :href="lanzouUrl" target="_blank" rel="noopener noreferrer">{{ lanzouText }}</a>
        </section>

        <section class="method">
          <header>
            <span class="badge is-soft">免安装</span>
            <h3>浏览器置顶窗</h3>
          </header>
          <p class="method-desc">不装任何东西，浏览器给一个系统级置顶的独立窗，支持逐字高亮和翻译。</p>
          <p class="method-note">Chrome / Edge 116+，Firefox 151+</p>
          <button type="button" class="method-btn" @click="usePip">用置顶窗</button>
        </section>
      </div>

      <div class="dlg-sec">
        <h4 class="sec-title">组件装好后，三步</h4>
        <ol class="dlg-steps">
          <li>
            <b>安装并运行</b>
            <span>安装版双击按提示装完自动启动；绿色版解压到任意目录，双击 <code>ACMUSIC桌面歌词.exe</code>，托盘出现图标。</span>
          </li>
          <li>
            <b>配对</b>
            <span>在组件「设置 › 连接」里看 6 位配对码，输入到这里。</span>
            <div class="pair-row">
              <input
                  v-model="pairCodeInput"
                  class="pair-input"
                  maxlength="6"
                  inputmode="numeric"
                  autocomplete="one-time-code"
                  placeholder="6 位配对码"
                  @keydown.enter="doPair"
              >
              <button type="button" class="pair-btn" :disabled="pairing || pairCodeInput.length < 6" @click="doPair">
                {{ pairing ? '配对中…' : '配对' }}
              </button>
            </div>
            <p v-if="pairError" class="pair-error">{{ pairError }}</p>
          </li>
          <li>
            <b>开启</b>
            <span>回到网页，点底栏或头像菜单里的桌面歌词入口。第一次连接浏览器会问「是否允许访问本地网络」，选允许。</span>
          </li>
        </ol>
      </div>

      <p class="dlg-callout">
        <b>权限：</b>拒绝本地网络权限后，按钮会一直转；到地址栏左侧的站点设置里把「本地网络访问」改成允许。
      </p>

      <p class="dlg-note">
        已配对过的网页不用再输配对码。组件每次启动会换新码，旧 token 仍然有效。<a class="dlg-more" href="/desktop-lyric/" target="_blank" rel="noopener noreferrer">看截图和说明 →</a>
      </p>
    </div>

    <span slot="footer" class="dlg-footer">
      <button type="button" class="dlg-pip" @click="usePip">不想装？用浏览器置顶窗</button>
      <span class="dlg-tip">也可以在 <a :href="repoUrl" target="_blank" rel="noopener noreferrer">仓库</a> 里自己打包</span>
      <a class="dlg-zip" :href="downloadUrl" target="_blank" rel="noopener noreferrer">绿色版 zip</a>
      <a class="dlg-zip" :href="lanzouUrl" target="_blank" rel="noopener noreferrer">{{ lanzouText }}</a>
      <a class="dlg-download" :href="installerUrl" target="_blank" rel="noopener noreferrer">
        <BaseIcon name="download" :size="16"/> 下载安装版
      </a>
    </span>
  </el-dialog>
</template>

<script>
import config from '@/config'
import * as desktopLyric from '@/utils/desktopLyric'

/**
 * 桌面歌词引导。
 *
 * 两条路径：
 * - 浏览器 Document PiP：免安装，直接系统级置顶；
 * - 本机组件：透明/置顶/鼠标穿透，需要先配对，配对码在组件设置里。
 *
 * 探测走组件 /health，不再裸开 WebSocket：配对上线后，未配对的 WS 会被拒绝，
 * 拿 onopen 当"在跑"会误报。
 */
export default {
  name: 'DesktopLyricGuide',
  props: {
    visible: { type: Boolean, default: false }
  },
  data() {
    return {
      // idle | checking | missing | unpaired | paired | unsupported
      state: 'idle',
      health: null,
      pairCodeInput: '',
      pairing: false,
      pairError: ''
    }
  },
  computed: {
    downloadUrl() {
      return (config.desktopLyric && config.desktopLyric.downloadUrl) || ''
    },
    installerUrl() {
      return (config.desktopLyric && config.desktopLyric.installerUrl) || ''
    },
    lanzouUrl() {
      return (config.desktopLyric && config.desktopLyric.lanzou && config.desktopLyric.lanzou.url) || ''
    },
    lanzouText() {
      const pwd = config.desktopLyric && config.desktopLyric.lanzou && config.desktopLyric.lanzou.password
      return pwd ? `蓝奏云（密码 ${pwd}）` : '蓝奏云'
    },
    repoUrl() {
      return (config.site && config.site.repo) || ''
    },
    statusText() {
      if (this.state === 'checking') return '正在检测本机组件…'
      if (this.state === 'unsupported') return '当前浏览器不支持连接本地组件'
      if (this.state === 'missing') return '没检测到组件（没装，或者没启动）'
      if (this.state === 'paired') return '组件在运行，且已经配对'
      if (this.state === 'unpaired') return `组件在运行（v${(this.health && this.health.version) || '?'}），还没配对`
      return '点「重新检测」看看本机有没有在跑'
    }
  },
  watch: {
    visible(val) {
      if (val) {
        this.pairCodeInput = ''
        this.pairError = ''
        this.probe()
      }
    }
  },
  methods: {
    async probe() {
      if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
        this.state = 'unsupported'
        return
      }
      this.state = 'checking'
      try {
        const h = await desktopLyric.health()
        this.health = h
        this.state = desktopLyric.isPaired() ? 'paired' : 'unpaired'
      } catch (e) {
        this.health = null
        this.state = 'missing'
      }
    },

    async doPair() {
      const code = String(this.pairCodeInput || '').replace(/\D/g, '')
      if (code.length !== 6) {
        this.pairError = '请输入组件里显示的 6 位配对码'
        return
      }
      this.pairing = true
      this.pairError = ''
      try {
        await desktopLyric.pair(code)
        this.state = 'paired'
        desktopLyric.enable()
        if (this.$message) this.$message({ message: '配对成功，桌面歌词已开启', type: 'success' })
        this.$emit('update:visible', false)
      } catch (e) {
        const codeMap = {
          'pair-failed': '配对码不对，或组件已经换了新码',
          'too-many-attempts': '尝试次数太多，等一分钟再试',
          'origin-not-allowed': '当前页面不在组件的允许来源里',
          'health-failed': '没连上组件，先确认它已经在运行'
        }
        this.pairError = codeMap[e.code] || '配对失败，请重试'
      } finally {
        this.pairing = false
      }
    },

    /** 不装组件的降级方案：交给播放器开一个 Document PiP 歌词窗 */
    usePip() {
      this.$bus.$emit('pipLyric')
      this.$emit('update:visible', false)
    }
  }
}
</script>

<style lang="scss" scoped>
// 只用主题 CSS 变量，不引 scss 变量（和 ChangelogDialog 一致，少一层 sass 依赖）
.dlg-body { font-size: 13px; line-height: 1.7; }

.dlg-lead {
  margin: 0 0 14px;
  color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));

  b { color: var(--c-text-primary, inherit); }
}

.dlg-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--c-bg-sunken, rgba(127, 127, 127, 0.12));
  font-size: 12px;
  color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));

  .dot {
    flex: 0 0 auto;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.35;
  }

  &.is-checking .dot { background: var(--c-accent, #8685ef); opacity: 1; animation: dl-pulse 1s ease-in-out infinite; }
  &.is-paired { color: #34c759; }
  &.is-paired .dot { background: #34c759; opacity: 1; }
  &.is-unpaired { color: #f0a020; }
  &.is-unpaired .dot { background: #f0a020; opacity: 1; }
  &.is-missing { color: #f0a020; }
  &.is-missing .dot { background: #f0a020; opacity: 1; }

  .retry {
    margin-left: auto;
    padding: 2px 8px;
    border: 1px solid var(--c-border-strong, rgba(127, 127, 127, 0.28));
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 11px;
    cursor: pointer;

    &:hover { background: var(--c-bg-hover, rgba(127, 127, 127, 0.12)); }
  }
}

@keyframes dl-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}

/* 两条路径：并列卡片，先让人选，不先铺安装步骤 */
.dlg-methods {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 20px;
}

.method {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 12px 13px;
  border: 1px solid var(--c-border, rgba(127, 127, 127, 0.2));
  border-radius: 10px;
  background: var(--c-bg-sunken, rgba(127, 127, 127, 0.08));

  &.is-recommended {
    border-color: var(--c-accent, #8685ef);
    background: color-mix(in srgb, var(--c-accent, #8685ef) 8%, transparent);
  }

  header { margin-bottom: 6px; }

  h3 {
    margin: 4px 0 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--c-text-primary, inherit);
  }

  .method-desc {
    margin: 0 0 6px;
    font-size: 12px;
    line-height: 1.6;
    color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));
  }

  .method-note {
    margin: 0 0 10px;
    font-size: 11px;
    color: var(--c-text-tertiary, rgba(128, 128, 128, 0.8));
  }

  .method-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    margin-top: auto;
    padding: 0 10px;
    border: 1px solid var(--c-border-strong, rgba(127, 127, 127, 0.28));
    border-radius: 7px;
    background: transparent;
    color: var(--c-text-primary, inherit);
    font: inherit;
    font-size: 12px;
    text-decoration: none;
    cursor: pointer;

    &.is-primary {
      border-color: var(--c-accent, #8685ef);
      background: var(--c-accent, #8685ef);
      color: #fff;
    }
  }

  .method-zip {
    display: block;
    margin-top: 8px;
    text-align: center;
    font-size: 11px;
    color: var(--c-accent-text, var(--c-accent, #8685ef));
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--c-accent, #8685ef);
    color: #fff;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.2px;

    &.is-soft {
      background: var(--c-bg-hover, rgba(127, 127, 127, 0.16));
      color: var(--c-text-secondary, inherit);
    }
  }
}

.dlg-sec { margin-bottom: 14px; }

.sec-title {
  margin: 0 0 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--c-border, rgba(127, 127, 127, 0.16));
  font-size: 12px;
  font-weight: 600;
  color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));
}

.dlg-steps {
  margin: 0;
  padding: 0;
  list-style: none;
  counter-reset: step;

  li {
    position: relative;
    margin: 0 0 12px;
    padding-left: 26px;
    font-size: 12px;
    color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));

    &::before {
      counter-increment: step;
      content: counter(step);
      position: absolute;
      left: 0;
      top: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: var(--c-bg-hover, rgba(127, 127, 127, 0.16));
      font-size: 10px;
      font-weight: 600;
      color: var(--c-text-secondary, inherit);
    }

    b {
      display: block;
      margin-bottom: 1px;
      color: var(--c-text-primary, inherit);
      font-weight: 600;
    }

    code {
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--c-bg-sunken, rgba(127, 127, 127, 0.16));
      font-size: 11px;
    }
  }
}

.pair-row {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.pair-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--c-border-strong, rgba(127, 127, 127, 0.28));
  border-radius: 7px;
  background: var(--c-bg-sunken, rgba(127, 127, 127, 0.1));
  color: var(--c-text-primary, inherit);
  font: inherit;
  font-size: 13px;
  letter-spacing: 2px;
  outline: none;

  &:focus { border-color: var(--c-accent, #8685ef); }
}

.pair-btn {
  flex: 0 0 auto;
  height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: 7px;
  background: var(--c-accent, #8685ef);
  color: #fff;
  font: inherit;
  font-size: 12px;
  cursor: pointer;

  &:disabled { opacity: 0.45; cursor: default; }
}

.pair-error {
  margin: 5px 0 0;
  color: #f06060;
  font-size: 11px;
}

.dlg-callout {
  margin: 0 0 10px;
  padding: 9px 11px;
  border-left: 2px solid var(--c-accent, #8685ef);
  border-radius: 0 7px 7px 0;
  background: var(--c-bg-sunken, rgba(127, 127, 127, 0.1));
  font-size: 11px;
  line-height: 1.6;
  color: var(--c-text-secondary, rgba(128, 128, 128, 0.9));

  b { color: var(--c-text-primary, inherit); }
}

.dlg-note {
  margin: 0;
  font-size: 11px;
  color: var(--c-text-tertiary, rgba(128, 128, 128, 0.8));
}

/* 指向 /desktop-lyric/ 介绍页（构建期注入版本的静态页，不是 SPA 路由，所以会用整页跳转） */
.dlg-more {
  margin-left: 4px;
  color: var(--c-accent, #8685ef);

  &:hover { text-decoration: underline; }
}

.dlg-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

/* 降级入口：做成文字链，别和主按钮抢视觉 */
.dlg-pip {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--c-accent, #8685ef);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;

  &:hover { filter: brightness(1.1); }
}

.dlg-tip {
  margin-right: auto;
  font-size: 12px;
  color: var(--c-text-tertiary, rgba(128, 128, 128, 0.85));

  a { color: var(--c-accent-text, var(--c-accent, #8685ef)); }
}

.dlg-download {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 16px;
  border-radius: 8px;
  background: var(--c-accent, #8685ef);
  color: #fff;
  font-size: 13px;
  text-decoration: none;
  transition: filter 140ms ease;

  &:hover { filter: brightness(1.08); color: #fff; }
}

.dlg-zip {
  font-size: 12px;
  color: var(--c-accent-text, var(--c-accent, #8685ef));
  text-decoration: underline;
  text-underline-offset: 3px;

  &:hover { filter: brightness(1.1); }
}

@media (max-width: 560px) {
  .dlg-methods { grid-template-columns: 1fr; }
}
</style>
