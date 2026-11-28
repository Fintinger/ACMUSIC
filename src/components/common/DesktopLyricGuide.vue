<template>
  <el-dialog
      :visible="visible"
      title="桌面歌词"
      width="520px"
      append-to-body
      @update:visible="$emit('update:visible', $event)"
  >
    <div class="dlg-body">
      <p class="dlg-lead">
        桌面歌词需要一个<b>本机小进程</b>来画那条透明置顶的歌词——浏览器自己做不到透明和鼠标穿透。
        装一次，之后网页连上它就行，不影响你继续用浏览器听歌。
      </p>

      <div class="dlg-status" :class="'is-' + state">
        <span class="dot"></span>
        <span class="txt">{{ statusText }}</span>
        <button type="button" class="retry" @click="probe">重新检测</button>
      </div>

      <ol class="dlg-steps">
        <li>
          <b>下载</b>组件压缩包，解压到任意目录（比如 <code>D:\Apps\ACMUSIC-DesktopLyric</code>）。
        </li>
        <li>
          双击 <code>ACMUSIC桌面歌词.exe</code>，托盘出现图标、歌词条浮在屏幕下方。
        </li>
        <li>
          回到这里，进全屏播放器，点「歌词」那一行最右边的显示器图标。
        </li>
      </ol>

      <p class="dlg-note">
        第一次连接浏览器会问「是否允许访问本地网络」，选允许；拒绝的话按钮会一直转。
        仅支持 Windows，目标机器不需要装 Node。
      </p>
    </div>

    <span slot="footer" class="dlg-footer">
      <button type="button" class="dlg-pip" @click="usePip">不想装？用浏览器置顶窗</button>
      <span class="dlg-tip">也可以在 <a :href="repoUrl" target="_blank" rel="noopener noreferrer">仓库</a> 里自己打包</span>
      <a class="dlg-download" :href="downloadUrl" target="_blank" rel="noopener noreferrer">
        <BaseIcon name="download" :size="16"/> 下载组件
      </a>
    </span>
  </el-dialog>
</template>

<script>
import config from '@/config'

/**
 * 桌面歌词组件引导。
 *
 * 浏览器没法自己把歌词贴到桌面上（透明/置顶/鼠标穿透都要原生窗口），所以这里
 * 只做三件事：说清楚它是什么、给下载、顺手探测一下本机有没有在跑。
 *
 * 探测就是开一个 ws 立刻关掉——和真正的桥同一个地址，最接近真实可用状态。
 * 注意这一步会触发 Chrome 的 Local Network Access 授权提示，属于预期行为。
 */
export default {
  name: 'DesktopLyricGuide',
  props: {
    visible: { type: Boolean, default: false }
  },
  data() {
    return {
      // idle | checking | running | missing | unsupported
      state: 'idle',
      socket: null,
      timer: null
    }
  },
  computed: {
    downloadUrl() {
      return (config.desktopLyric && config.desktopLyric.downloadUrl) || ''
    },
    repoUrl() {
      return (config.site && config.site.repo) || ''
    },
    statusText() {
      return {
        idle: '点「重新检测」看看本机有没有在跑',
        checking: '正在检测…',
        running: '已检测到组件在运行，直接去播放器点那个按钮就行',
        missing: '没检测到组件（没装，或者没启动）',
        unsupported: '当前浏览器不支持连接本地组件'
      }[this.state] || ''
    }
  },
  watch: {
    visible(val) {
      if (val) this.probe()
    }
  },
  beforeDestroy() {
    this.teardown()
  },
  methods: {
    teardown() {
      clearTimeout(this.timer)
      this.timer = null
      if (this.socket) {
        try { this.socket.close() } catch (e) { /* ignore */ }
        this.socket = null
      }
    },
    probe() {
      this.teardown()
      if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') {
        this.state = 'unsupported'
        return
      }      this.state = 'checking'
      const port = (config.desktopLyric && config.desktopLyric.port) || 3721
      let done = false
      const finish = (state) => {
        if (done) return
        done = true
        this.state = state
        this.teardown()
      }
      this.timer = setTimeout(() => finish('missing'), 1600)
      try {
        this.socket = new WebSocket('ws://127.0.0.1:' + port)
      } catch (e) {
        finish('missing')
        return
      }
      this.socket.onopen = () => finish('running')
      this.socket.onerror = () => finish('missing')
      this.socket.onclose = () => finish('missing')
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
.dlg-body { font-size: 13px; line-height: 1.8; }

.dlg-lead {
  margin: 0 0 14px;
  // 用站内真实 token（--c-text-*），别再写 rgba(0,0,0) 的兜底——
  // 深色模式下没定义时会落到黑色，整段看不见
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
  &.is-running { color: #34c759; }
  &.is-running .dot { background: #34c759; opacity: 1; }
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

.dlg-steps {
  margin: 0 0 12px;
  padding-left: 20px;

  li { margin-bottom: 6px; }

  code {
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--c-bg-sunken, rgba(127, 127, 127, 0.16));
    font-size: 12px;
  }
}

.dlg-note {
  margin: 0;
  font-size: 12px;
  color: var(--c-text-tertiary, rgba(128, 128, 128, 0.85));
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
</style>
