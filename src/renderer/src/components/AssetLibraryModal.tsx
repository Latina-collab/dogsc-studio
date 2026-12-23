/**
 * 素材库（G3）与跨工程收藏（G4）管理弹窗。
 *
 * - 支持按视频 / 图片 / 音频分类筛选、关键词搜索与导入本地素材到库；
 * - 检测源文件缺失状态并禁用复用操作，移出库前明确二次确认“绝不删除磁盘原文件”；
 * - 跨工程收藏持久化保存且受缓存清理白名单（G7）保护，支持在任意工程快速复用。
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  List,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  AppstoreOutlined,
  AudioOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  FolderAddOutlined,
  PictureOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  StarFilled,
  StarOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons'

export type LibraryAssetKind = 'video' | 'image' | 'audio'

export interface LibraryAssetItem {
  id: string
  kind: LibraryAssetKind
  name: string
  sourcePath: string
  category: string
  tags: string[]
  duration: number
  width: number
  height: number
  fps: number
  size: number
  hasAudio: boolean
  addedAt: string
  /** 运行时检测：源文件是否缺失 */
  missing?: boolean
}

export interface FavoriteAssetEntry {
  id: string
  kind: LibraryAssetKind | 'preset'
  name: string
  sourcePath: string
  note?: string
  createdAt: string
  /** 运行时检测：源文件是否缺失 */
  missing?: boolean
}

export interface AssetLibraryModalProps {
  open: boolean
  onClose: () => void
  onAppendVideoToTimeline: (assetPath: string, name: string) => void
  onAddPipVideo: (assetPath: string, name: string) => void
  onAddBgmAudio: (assetPath: string, name: string) => void
  onSetBackgroundImage?: (assetPath: string) => void
}

interface Stage6AssetBridge {
  listLibraryAssets?: () => Promise<LibraryAssetItem[]>
  importLibraryAsset?: () => Promise<{
    ok: boolean
    canceled?: boolean
    item?: LibraryAssetItem
    items?: LibraryAssetItem[]
    error?: string
  }>
  removeLibraryAsset?: (id: string) => Promise<{ ok: boolean; items: LibraryAssetItem[] }>
  listFavorites?: () => Promise<FavoriteAssetEntry[]>
  toggleFavoriteAsset?: (input: {
    sourcePath: string
    name: string
    kind?: 'video' | 'image' | 'audio' | 'preset'
    note?: string
  }) => Promise<{ ok: boolean; favorited: boolean; favorites: FavoriteAssetEntry[] }>
}

type KindFilter = 'all' | LibraryAssetKind

function getAssetBridge(): Stage6AssetBridge {
  return (window.dogsc as unknown as Stage6AssetBridge) ?? {}
}

function normalizeAssetKey(sourcePath: string, kind?: string): string {
  if (kind === 'preset') return sourcePath.trim()
  return sourcePath.trim().replace(/\//g, '\\').toLowerCase()
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return idx === 0 ? `${Math.round(value)} ${units[idx]}` : `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
  return `${pad(mins)}:${pad(secs)}`
}

function getKindMeta(kind: LibraryAssetKind | 'preset'): {
  label: string
  color: string
  icon: ReactNode
} {
  switch (kind) {
    case 'video':
      return { label: '视频', color: 'blue', icon: <VideoCameraOutlined /> }
    case 'image':
      return { label: '图片', color: 'green', icon: <PictureOutlined /> }
    case 'audio':
      return { label: '音频', color: 'purple', icon: <AudioOutlined /> }
    default:
      return { label: '预设', color: 'gold', icon: <AppstoreOutlined /> }
  }
}

export default function AssetLibraryModal({
  open,
  onClose,
  onAppendVideoToTimeline,
  onAddPipVideo,
  onAddBgmAudio,
  onSetBackgroundImage,
}: AssetLibraryModalProps) {
  const [activeTab, setActiveTab] = useState<'library' | 'favorites'>('library')
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [libraryQuery, setLibraryQuery] = useState('')
  const [favoriteQuery, setFavoriteQuery] = useState('')

  const [assets, setAssets] = useState<LibraryAssetItem[]>([])
  const [favorites, setFavorites] = useState<FavoriteAssetEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const bridge = getAssetBridge()
    setLoading(true)
    try {
      const [assetList, favoriteList] = await Promise.all([
        bridge.listLibraryAssets ? bridge.listLibraryAssets() : Promise.resolve([]),
        bridge.listFavorites ? bridge.listFavorites() : Promise.resolve([]),
      ])
      setAssets(Array.isArray(assetList) ? assetList : [])
      setFavorites(Array.isArray(favoriteList) ? favoriteList : [])
    } catch (err) {
      message.error(`加载素材库失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      void refresh()
    }
  }, [open, refresh])

  const favoriteKeySet = useMemo(() => {
    const set = new Set<string>()
    for (const fav of favorites) {
      set.add(normalizeAssetKey(fav.sourcePath, fav.kind))
    }
    return set
  }, [favorites])

  const filteredAssets = useMemo(() => {
    const keyword = libraryQuery.trim().toLowerCase()
    return assets.filter(item => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false
      if (!keyword) return true
      const inName = item.name.toLowerCase().includes(keyword)
      const inPath = item.sourcePath.toLowerCase().includes(keyword)
      const inCategory = (item.category || '').toLowerCase().includes(keyword)
      const inTags = Array.isArray(item.tags) && item.tags.some(t => t.toLowerCase().includes(keyword))
      return inName || inPath || inCategory || inTags
    })
  }, [assets, kindFilter, libraryQuery])

  const filteredFavorites = useMemo(() => {
    const keyword = favoriteQuery.trim().toLowerCase()
    if (!keyword) return favorites
    return favorites.filter(fav => {
      const inName = fav.name.toLowerCase().includes(keyword)
      const inPath = fav.sourcePath.toLowerCase().includes(keyword)
      const inNote = (fav.note || '').toLowerCase().includes(keyword)
      return inName || inPath || inNote
    })
  }, [favorites, favoriteQuery])

  const missingAssetCount = useMemo(() => assets.filter(a => a.missing).length, [assets])
  const missingFavoriteCount = useMemo(() => favorites.filter(f => f.missing).length, [favorites])

  const handleImportAsset = async () => {
    const bridge = getAssetBridge()
    if (!bridge.importLibraryAsset) {
      message.warning('当前环境尚未启用素材库导入接口')
      return
    }
    setImporting(true)
    try {
      const res = await bridge.importLibraryAsset()
      if (res.canceled) return
      if (!res.ok) {
        message.error(res.error || '导入素材到库失败')
        return
      }
      if (Array.isArray(res.items)) {
        setAssets(res.items)
      } else {
        await refresh()
      }
      message.success(res.item ? `已导入素材：${res.item.name}` : '已导入素材到素材库')
    } catch (err) {
      message.error(`导入素材失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setImporting(false)
    }
  }

  const handleRemoveLibraryAsset = async (item: LibraryAssetItem) => {
    const bridge = getAssetBridge()
    if (!bridge.removeLibraryAsset) {
      message.warning('当前环境尚未启用素材移出接口')
      return
    }
    setBusyKey(`remove:${item.id}`)
    try {
      const res = await bridge.removeLibraryAsset(item.id)
      if (res.ok) {
        setAssets(Array.isArray(res.items) ? res.items : prev => prev.filter(x => x.id !== item.id))
        message.success(`已从素材库移出「${item.name}」（未删除磁盘原文件）`)
      } else {
        message.error('移出素材失败')
      }
    } catch (err) {
      message.error(`移出素材失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusyKey(null)
    }
  }

  const handleToggleFavorite = async (input: {
    sourcePath: string
    name: string
    kind: LibraryAssetKind | 'preset'
    note?: string
  }) => {
    const bridge = getAssetBridge()
    if (!bridge.toggleFavoriteAsset) {
      message.warning('当前环境尚未启用收藏接口')
      return
    }
    const key = normalizeAssetKey(input.sourcePath, input.kind)
    setBusyKey(`fav:${key}`)
    try {
      const res = await bridge.toggleFavoriteAsset(input)
      if (res.ok) {
        setFavorites(Array.isArray(res.favorites) ? res.favorites : [])
        message.success(res.favorited ? `已收藏「${input.name}」` : `已取消收藏「${input.name}」`)
      } else {
        message.error('更新收藏状态失败')
      }
    } catch (err) {
      message.error(`更新收藏状态失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusyKey(null)
    }
  }

  const renderReuseActions = (entry: {
    kind: LibraryAssetKind | 'preset'
    sourcePath: string
    name: string
    missing?: boolean
  }) => {
    const disabled = Boolean(entry.missing)
    const missingTip = disabled ? '源文件已缺失，无法复用' : undefined

    if (entry.kind === 'video') {
      return (
        <>
          <Tooltip title={missingTip}>
            <Button
              size="small"
              type="primary"
              ghost
              disabled={disabled}
              onClick={() => onAppendVideoToTimeline(entry.sourcePath, entry.name)}
            >
              拼接到主轨 (D1)
            </Button>
          </Tooltip>
          <Tooltip title={missingTip}>
            <Button
              size="small"
              disabled={disabled}
              onClick={() => onAddPipVideo(entry.sourcePath, entry.name)}
            >
              加为画中画 (D6)
            </Button>
          </Tooltip>
        </>
      )
    }

    if (entry.kind === 'audio') {
      return (
        <Tooltip title={missingTip}>
          <Button
            size="small"
            type="primary"
            ghost
            disabled={disabled}
            onClick={() => onAddBgmAudio(entry.sourcePath, entry.name)}
          >
            加为背景音乐 (E4)
          </Button>
        </Tooltip>
      )
    }

    if (entry.kind === 'image') {
      const bgDisabled = disabled || !onSetBackgroundImage
      return (
        <Tooltip title={missingTip || (!onSetBackgroundImage ? '当前视图暂不支持设置背景图' : undefined)}>
          <Button
            size="small"
            type="primary"
            ghost
            disabled={bgDisabled}
            onClick={() => onSetBackgroundImage?.(entry.sourcePath)}
          >
            设为背景图
          </Button>
        </Tooltip>
      )
    }

    return null
  }

  const renderLibraryTab = () => (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <Segmented
          value={kindFilter}
          onChange={v => setKindFilter(v as KindFilter)}
          options={[
            { label: `全部 (${assets.length})`, value: 'all' },
            { label: `视频 (${assets.filter(a => a.kind === 'video').length})`, value: 'video' },
            { label: `图片 (${assets.filter(a => a.kind === 'image').length})`, value: 'image' },
            { label: `音频 (${assets.filter(a => a.kind === 'audio').length})`, value: 'audio' },
          ]}
        />
        <Space size={8} wrap>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜索名称、标签或路径…"
            value={libraryQuery}
            onChange={e => setLibraryQuery(e.target.value)}
            style={{ width: 220 }}
          />
          <Button
            type="primary"
            icon={<FolderAddOutlined />}
            loading={importing}
            onClick={() => void handleImportAsset()}
          >
            导入素材到库
          </Button>
        </Space>
      </div>

      {missingAssetCount > 0 && (
        <Alert
          type="warning"
          showIcon
          icon={<ExclamationCircleOutlined />}
          message={`素材库中有 ${missingAssetCount} 个素材的源文件已缺失`}
          description="缺失项已自动禁用复用操作；若原文件已移走或不再使用，可安全点击「移出库」清理记录。"
        />
      )}

      {filteredAssets.length === 0 && !loading ? (
        <Empty
          description={
            assets.length === 0
              ? '素材库为空，点击右上角「导入素材到库」添加常用视频、图片或配乐'
              : '没有符合当前筛选条件的素材'
          }
          style={{ padding: '32px 0' }}
        />
      ) : (
        <List
          loading={loading}
          dataSource={filteredAssets}
          style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 4 }}
          renderItem={item => {
            const meta = getKindMeta(item.kind)
            const favKey = normalizeAssetKey(item.sourcePath, item.kind)
            const isFavorited = favoriteKeySet.has(favKey)
            const dimsText = item.width > 0 && item.height > 0 ? `${item.width}×${item.height}` : ''
            const fpsText = item.kind === 'video' && item.fps > 0 ? `${Math.round(item.fps)}fps` : ''
            const durText = formatDuration(item.duration)
            const sizeText = formatFileSize(item.size)
            const metaParts = [
              dimsText && fpsText ? `${dimsText} @ ${fpsText}` : dimsText,
              durText ? `时长 ${durText}` : '',
              sizeText,
              item.category,
            ].filter(Boolean)

            return (
              <List.Item style={{ padding: '12px 8px', alignItems: 'flex-start' }}>
                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={6} wrap>
                      <Tag icon={meta.icon} color={meta.color} style={{ marginInlineEnd: 0 }}>
                        {meta.label}
                      </Tag>
                      <Typography.Text strong style={{ fontSize: 14 }}>
                        {item.name}
                      </Typography.Text>
                      {item.missing && <Tag color="error">源文件已缺失</Tag>}
                      {isFavorited && <Tag color="gold">已收藏</Tag>}
                    </Space>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {metaParts.join(' · ') || '本地素材'}
                    </Typography.Text>
                  </div>

                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 11, maxWidth: '100%' }}
                    ellipsis={{ tooltip: item.sourcePath }}
                  >
                    {item.sourcePath}
                  </Typography.Text>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={6} wrap>
                      {renderReuseActions(item)}
                    </Space>
                    <Space size={4}>
                      <Button
                        size="small"
                        type="text"
                        loading={busyKey === `fav:${favKey}`}
                        icon={
                          isFavorited ? (
                            <StarFilled style={{ color: '#faad14' }} />
                          ) : (
                            <StarOutlined />
                          )
                        }
                        onClick={() =>
                          void handleToggleFavorite({
                            sourcePath: item.sourcePath,
                            name: item.name,
                            kind: item.kind,
                          })
                        }
                      >
                        {isFavorited ? '取消收藏' : '收藏'}
                      </Button>
                      <Popconfirm
                        title="确认从素材库移出该记录？"
                        description="仅从素材库移除记录，绝不删除磁盘原文件。"
                        okText="确认移出"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => void handleRemoveLibraryAsset(item)}
                      >
                        <Button
                          size="small"
                          type="text"
                          danger
                          icon={<DeleteOutlined />}
                          loading={busyKey === `remove:${item.id}`}
                        >
                          移出库
                        </Button>
                      </Popconfirm>
                    </Space>
                  </div>
                </div>
              </List.Item>
            )
          }}
        />
      )}
    </Space>
  )

  const renderFavoritesTab = () => (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        icon={<SafetyCertificateOutlined />}
        message="跨工程持久收藏（受缓存清理保护）"
        description="收藏列表保存在全局配置目录并加入缓存清理（G7）保护白名单，在任意新建或历史工程中均可一键复用。"
      />

      {missingFavoriteCount > 0 && (
        <Alert
          type="error"
          showIcon
          icon={<ExclamationCircleOutlined />}
          message={`有 ${missingFavoriteCount} 个收藏项的源文件已缺失`}
          description="对应路径在磁盘上不存在，复用按钮已禁用；恢复原文件或取消收藏后可解除提示。"
        />
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索收藏名称、备注或路径…"
          value={favoriteQuery}
          onChange={e => setFavoriteQuery(e.target.value)}
          style={{ width: 260 }}
        />
      </div>

      {filteredFavorites.length === 0 && !loading ? (
        <Empty
          description={
            favorites.length === 0
              ? '暂无跨工程收藏，可在「素材库（G3）」点击星标收藏常用素材'
              : '没有符合当前搜索条件的收藏项'
          }
          style={{ padding: '32px 0' }}
        />
      ) : (
        <List
          loading={loading}
          dataSource={filteredFavorites}
          style={{ maxHeight: 380, overflowY: 'auto', paddingRight: 4 }}
          renderItem={fav => {
            const meta = getKindMeta(fav.kind)
            const favKey = normalizeAssetKey(fav.sourcePath, fav.kind)
            const createdLabel = fav.createdAt ? new Date(fav.createdAt).toLocaleString() : ''

            return (
              <List.Item style={{ padding: '12px 8px', alignItems: 'flex-start' }}>
                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={6} wrap>
                      <Tag icon={meta.icon} color={meta.color} style={{ marginInlineEnd: 0 }}>
                        {meta.label}
                      </Tag>
                      <Typography.Text strong style={{ fontSize: 14 }}>
                        {fav.name}
                      </Typography.Text>
                      {fav.missing && <Tag color="error">源文件已缺失</Tag>}
                    </Space>
                    {createdLabel && (
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        收藏于 {createdLabel}
                      </Typography.Text>
                    )}
                  </div>

                  {fav.note && (
                    <Typography.Text style={{ fontSize: 12 }}>
                      备注：{fav.note}
                    </Typography.Text>
                  )}

                  <Typography.Text
                    type="secondary"
                    style={{ fontSize: 11, maxWidth: '100%' }}
                    ellipsis={{ tooltip: fav.sourcePath }}
                  >
                    {fav.sourcePath}
                  </Typography.Text>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <Space size={6} wrap>
                      {renderReuseActions(fav)}
                    </Space>
                    <Button
                      size="small"
                      type="text"
                      danger
                      loading={busyKey === `fav:${favKey}`}
                      icon={<StarFilled style={{ color: '#faad14' }} />}
                      onClick={() =>
                        void handleToggleFavorite({
                          sourcePath: fav.sourcePath,
                          name: fav.name,
                          kind: fav.kind,
                          note: fav.note,
                        })
                      }
                    >
                      取消收藏
                    </Button>
                  </div>
                </div>
              </List.Item>
            )
          }}
        />
      )}
    </Space>
  )

  return (
    <Modal
      title="素材库与跨工程收藏"
      open={open}
      onCancel={onClose}
      width={860}
      destroyOnClose={false}
      footer={
        <Space>
          <Button icon={<ReloadOutlined />} onClick={() => void refresh()} loading={loading}>
            刷新列表
          </Button>
          <Button type="primary" onClick={onClose}>
            关闭
          </Button>
        </Space>
      }
    >
      <Tabs
        activeKey={activeTab}
        onChange={key => setActiveTab(key as 'library' | 'favorites')}
        items={[
          {
            key: 'library',
            label: (
              <Space size={6}>
                <span>素材库（G3）</span>
                <Badge count={assets.length} showZero color="#1677ff" />
              </Space>
            ),
            children: renderLibraryTab(),
          },
          {
            key: 'favorites',
            label: (
              <Space size={6}>
                <span>跨工程收藏（G4）</span>
                <Badge count={favorites.length} showZero color="#faad14" />
              </Space>
            ),
            children: renderFavoritesTab(),
          },
        ]}
      />
    </Modal>
  )
}
