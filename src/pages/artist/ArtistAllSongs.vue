<template>
  <div class="artistAllSongs">
    <header class="asp-head">
      <div class="asp-avatar">
        <cover-image v-if="arBasicInfo.img1v1Url || arBasicInfo.picUrl"
                     :src="arBasicInfo.img1v1Url || arBasicInfo.picUrl"
                     :alt="(arBasicInfo.name || '歌手') + '的头像'" eager/>
        <div v-else class="asp-avatar-ph"><BaseIcon name="user" :size="28"/></div>
      </div>
      <div class="asp-info">
        <h1 class="asp-name">{{ arBasicInfo.name || '全部歌曲' }}</h1>
        <p v-if="isSearching" class="asp-meta">
          <span>“{{ activeKeyword }}”的歌手内搜索结果</span>
          <span v-if="!searchLoading && !searchError">{{ searchSongs.length }} 首</span>
        </p>
        <p v-else class="asp-meta">
          <span>共 {{ total || arBasicInfo.musicSize || '—' }} 首</span>
          <span v-if="songs.length">已加载 {{ songs.length }} 首</span>
        </p>
      </div>
      <div class="asp-actions">
        <PlayAllButton v-if="displaySongs.length" :tracks="displaySongs" size="md"/>
        <button v-if="arBasicInfo.id" class="asp-back" @click="$bus.$emit('arClk', id)">返回歌手页</button>
      </div>
    </header>

    <form class="asp-search" role="search" @submit.prevent="submitSearch">
      <BaseIcon class="asp-search-icon" name="search" :size="16"/>
      <input v-model="searchInput" type="text" maxlength="100" autocomplete="off"
             placeholder="搜索该歌手的歌曲" aria-label="搜索该歌手的歌曲"/>
      <button v-if="searchInput" type="button" class="asp-search-clear"
              title="清空搜索并查看全部歌曲" aria-label="清空搜索并查看全部歌曲"
              @click="clearSearch">
        <BaseIcon name="close" :size="14"/>
      </button>
      <button type="submit" class="asp-search-submit">搜索</button>
    </form>

    <TracksLayout v-if="displaySongs.length" :list="displaySongs" :need-btn="false"/>

    <template v-if="isSearching">
      <div v-if="searchLoading" class="asp-state">
        <BaseIcon class="is-spinning" name="loader"/> 正在搜索该歌手的歌曲…
      </div>
      <EmptyState v-else-if="searchError" compact title="搜索失败"
                  desc="请检查网络后重试" action-text="重新搜索"
                  @action="runSearch(activeKeyword)"/>
      <EmptyState v-else-if="!searchSongs.length" compact
                  title="没有找到该歌手的相关歌曲"
                  desc="换个关键词试试，或清空搜索查看全部歌曲"
                  action-text="查看全部歌曲" @action="clearSearch"/>
    </template>

    <template v-else>
      <div v-if="firstLoading || (loading && !songs.length)" class="asp-state">
        <BaseIcon class="is-spinning" name="loader"/> 加载中…
      </div>
      <div v-else-if="error" class="asp-state">
        {{ songs.length ? '更多歌曲加载失败，已加载内容仍可查看' : '歌曲加载失败，请检查网络' }}
        <button class="asp-retry" @click="load">重试</button>
      </div>
      <EmptyState v-else-if="!songs.length" compact title="暂无歌曲"/>
      <LoadMore v-else :load="load" :loading="loading" :noMore="noMore" noMoreText="已加载全部歌曲"/>
    </template>
  </div>
</template>

<script>
/**
 * 歌手全部歌曲页
 * - 入口：歌手详情页「热门歌曲 · 全部」/「搜索该歌手的歌曲」
 * - 列表数据源：/artist/songs?id&limit&offset，返回 { songs, total, more }
 *   热门歌曲最多只有 50 首（/artist/top/song 上限），全量歌曲只能靠这个接口 offset 翻页
 * - 搜索：/cloudsearch 拿到候选后用歌曲的 ar/artists 精确匹配当前歌手 ID，
 *   避免同名歌手或翻唱混入；清空关键词后恢复原来的分页列表
 */
import EmptyState from '@/components/common/EmptyState';
import LoadMore from "@/components/LoadMore";
import TracksLayout from "@/components/layout/TracksLayout";
import CoverImage from "@/components/common/CoverImage";
import PlayAllButton from "@/components/common/PlayAllButton";
import * as artistApi from "@/api/Artist";
import * as searchApi from "@/api/Search";

const PAGE_SIZE = 50;
const SEARCH_LIMIT = 100;

function normalizeKeyword(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export default {
  name: "ArtistAllSongs",
  components: {EmptyState, LoadMore, TracksLayout, CoverImage, PlayAllButton},
  props: ["id", "keyword"],
  data() {
    return {
      arBasicInfo: {},
      artistRequest: null,
      artistVersion: 0,
      songs: [],
      total: 0,
      // 接口 more 字段：是否还有下一页
      more: true,
      offset: 0,
      loading: false,
      firstLoading: true,
      error: false,
      listVersion: 0,
      searchInput: normalizeKeyword(this.keyword),
      searchSongs: [],
      searchLoading: false,
      searchError: false,
      searchVersion: 0,
      // 记住已加载的歌手 id / 搜索词：同一状态走 keep-alive 回来时不重新拉取
      loadedId: null,
      loadedKeyword: null,
    }
  },
  computed: {
    activeKeyword() {
      return normalizeKeyword(this.keyword)
    },
    isSearching() {
      return !!this.activeKeyword
    },
    displaySongs() {
      return this.isSearching ? this.searchSongs : this.songs
    },
    // 接口说没有了，或已拿到的条数够了，都算到底（dedupe 可能让长度略少于 total，所以用 >=）
    noMore() {
      return !this.more || (this.total > 0 && this.songs.length >= this.total)
    }
  },
  watch: {
    id() { this.init() },
    keyword() { this.init() },
  },
  methods: {
    /** 搜索需要歌手名来提高召回；详情失败不阻断搜索，此时只用关键词查 */
    loadArtistInfo() {
      if (this.arBasicInfo.name) return Promise.resolve(this.arBasicInfo)
      if (this.artistRequest) return this.artistRequest
      const requestId = this.id
      const version = this.artistVersion
      this.artistRequest = artistApi.detail(requestId)
        .then(res => {
          const artist = (res.data && res.data.artist) || {}
          if (version === this.artistVersion && requestId === this.id) this.arBasicInfo = artist
          return artist
        })
        .catch(() => ({}))
      return this.artistRequest
    },
    resetList() {
      this.listVersion++
      this.songs = []
      this.offset = 0
      this.total = 0
      this.more = true
      this.loading = false
      this.firstLoading = true
      this.error = false
    },
    load() {
      if (this.loading || this.noMore) return
      const requestId = this.id
      const version = this.listVersion
      this.loading = true
      this.error = false
      return artistApi.songs(requestId, PAGE_SIZE, this.offset)
        .then(res => {
          if (version !== this.listVersion || requestId !== this.id) return
          const data = res.data || {}
          if (!Array.isArray(data.songs)) throw new Error('Invalid songs response')
          const list = data.songs
          if (data.total) this.total = data.total
          const seen = new Set(this.songs.map(s => s.id))
          this.songs = this.songs.concat(list.filter(s => !seen.has(s.id)))
          this.offset += list.length
          // 接口没有 more 时按"本页是否满页"兜底判断
          this.more = data.more === undefined ? list.length >= PAGE_SIZE : !!data.more
        })
        .catch(() => {
          if (version === this.listVersion && requestId === this.id) this.error = true
        })
        .finally(() => {
          // 失败也必须复位，否则「加载中…」永久卡死
          if (version !== this.listVersion || requestId !== this.id) return
          this.loading = false
          this.firstLoading = false
        })
    },
    /** 单曲搜索优先走增强接口，不可用时回退普通云搜索 */
    requestSearch(keywords) {
      const params = {keywords, type: 1, limit: SEARCH_LIMIT, offset: 0}
      return searchApi.searchEnhanced(params)
        .then(res => {
          const body = res && res.data
          if (!body || !body.result || !Array.isArray(body.result.songs)) {
            throw new Error('Invalid enhanced search result')
          }
          return res
        })
        .catch(() => searchApi.searchV2(params))
    },
    async runSearch(query, artistPromise) {
      const keyword = normalizeKeyword(query)
      if (!keyword) return
      const requestId = this.id
      const version = ++this.searchVersion
      this.searchLoading = true
      this.searchError = false
      this.searchSongs = []
      try {
        const artist = await (artistPromise || this.loadArtistInfo())
        if (version !== this.searchVersion || requestId !== this.id) return
        const artistName = artist && artist.name ? String(artist.name).trim() : ''
        // 先带歌手名查；没有命中时退回只用歌名再查一次，兼容歌手名写法差异
        const queries = artistName ? [`${artistName} ${keyword}`, keyword] : [keyword]
        let matches = []
        for (const keywords of queries) {
          const res = await this.requestSearch(keywords)
          if (version !== this.searchVersion || requestId !== this.id) return
          const body = res && res.data
          if (!body || (body.code != null && Number(body.code) !== 200)
              || !body.result || !Array.isArray(body.result.songs)) {
            throw new Error('Invalid search response')
          }
          const seen = new Set()
          matches = body.result.songs.filter(song => {
            if (!song || song.id == null || seen.has(String(song.id))) return false
            // 不同接口可能只填 ar 或只填 artists，两边都检查，避免漏掉正确归属
            const artists = [
              ...(Array.isArray(song.ar) ? song.ar : []),
              ...(Array.isArray(song.artists) ? song.artists : []),
            ]
            const belongs = artists.some(item =>
              item && item.id != null && String(item.id) === String(requestId)
            )
            if (belongs) seen.add(String(song.id))
            return belongs
          })
          if (matches.length) break
        }
        this.searchSongs = matches
      } catch (_) {
        if (version === this.searchVersion && requestId === this.id) {
          this.searchSongs = []
          this.searchError = true
        }
      } finally {
        if (version === this.searchVersion && requestId === this.id) this.searchLoading = false
      }
    },
    submitSearch() {
      const keyword = normalizeKeyword(this.searchInput)
      if (!keyword) {
        this.clearSearch()
        return
      }
      if (keyword === this.activeKeyword) {
        this.searchInput = keyword
        this.runSearch(keyword)
        return
      }
      this.$router.push({name: 'artistAllSongs', query: {id: this.id, keyword}})
    },
    clearSearch() {
      this.searchInput = ''
      if (!this.isSearching) return
      // 已加载的分页歌曲一直保留在 songs 中，清空后立即恢复；
      // 若首次进入就是搜索页，init 会补拉全部歌曲的第一页。
      this.$router.push({name: 'artistAllSongs', query: {id: this.id}})
    },
    init() {
      const requestId = this.id
      const keyword = this.activeKeyword
      this.searchInput = keyword
      if (this.loadedId === requestId && this.loadedKeyword === keyword) return
      const idChanged = this.loadedId !== requestId
      this.loadedId = requestId
      this.loadedKeyword = keyword
      this.searchVersion++
      this.searchSongs = []
      this.searchLoading = false
      this.searchError = false
      if (idChanged) {
        this.artistVersion++
        this.artistRequest = null
        this.arBasicInfo = {}
        this.resetList()
      }
      const artistRequest = this.loadArtistInfo()
      if (keyword) {
        this.runSearch(keyword, artistRequest)
      } else if (idChanged || (this.firstLoading && !this.loading)) {
        this.load()
      }
    }
  },
  activated() {
    this.init()
  },
  beforeDestroy() {
    this.listVersion++
    this.searchVersion++
    this.artistVersion++
  }
}
</script>

<style lang="scss" scoped>
@import "src/assets/scss/artistSubPage";

// 容器由外层 el-main 统一（max-width 1400 + 24 padding）
.artistAllSongs { padding-bottom: 80px; }

// 页头右侧动作：播放全部 + 返回；margin-left:auto 把整组推到最右
.asp-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.asp-search {
  display: flex;
  align-items: center;
  gap: 8px;
  width: min(440px, 100%);
  height: 38px;
  box-sizing: border-box;
  margin: -8px 0 24px;
  padding-left: 13px;
  border: 1px solid var(--c-border);
  border-radius: 19px;
  background: var(--c-bg-elevated);
  color: $font-black-2;

  &:focus-within { border-color: $color-main; }

  .asp-search-icon { flex-shrink: 0; }

  input {
    min-width: 0;
    flex: 1;
    height: 100%;
    border: 0;
    outline: 0;
    background: transparent;
    color: $font-black-1;
    font-family: inherit;
    font-size: 13px;
  }

  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border: 0;
    background: transparent;
    color: $font-black-2;
    font-family: inherit;
    cursor: pointer;
  }

  .asp-search-clear {
    width: 28px;
    height: 28px;
    border-radius: 50%;

    &:hover { background: var(--c-bg-hover); color: $color-main-text; }
  }

  .asp-search-submit {
    align-self: stretch;
    padding: 0 17px;
    border-left: 1px solid var(--c-border);
    border-radius: 0 19px 19px 0;
    font-size: 13px;

    &:hover { color: $color-main-text; background: var(--c-bg-hover); }
  }
}
</style>
