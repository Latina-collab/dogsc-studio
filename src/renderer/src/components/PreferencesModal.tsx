/**
 * DogSC Windows — 偏好设置弹窗（G8 自定义快捷键 / G11 深浅双主题）
 */
import { useEffect, useState } from 'react'
import { Alert, Button, Card, Input, Modal, Segmented, Space, Tabs, Typography, message } from 'antd'

const { Text } = Typography

export interface EditorShortcutMap {
  playPause: string
  split: string
  deleteSegment: string
  undo: string
  redo: string
  saveProject: string
  exportVideo: string
  addMarker: string
}

export interface ShortcutPreferences {
  editor: EditorShortcutMap
  globalRecording: {
    toggleRecord: string
    togglePause: string
    addMarker: string
  }
}

const EDITOR_LABELS: Record<keyof EditorShortcutMap, string> = {
  playPause: '播放 / 暂停',
  split: '在播放头分割',
  deleteSegment: '删除选中片段',
  undo: '撤销',
  redo: '重做',
  saveProject: '保存工程',
  exportVideo: '打开导出设置',
  addMarker: '添加时间线标记',
}

interface Props {
  open: boolean
  onClose: () => void
  themeMode: 'dark' | 'light'
  onThemeModeChange: (mode: 'dark' | 'light') => void
  shortcuts: ShortcutPreferences
  onShortcutsChange: (next: ShortcutPreferences) => void
}

function formatKeyCombo(e: React.KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null
  const parts: string[] = []
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(e.code)
  return parts.join('+')
}

export default function PreferencesModal({
  open,
  onClose,
  themeMode,
  onThemeModeChange,
  shortcuts,
  onShortcutsChange,
}: Props) {
  const [draft, setDraft] = useState<ShortcutPreferences>(shortcuts)
  const [conflicts, setConflicts] = useState<string[]>([])

  useEffect(() => {
    if (open) {
      setDraft(shortcuts)
      setConflicts([])
    }
  }, [open, shortcuts])

  const handleSave = async () => {
    const res = await window.dogsc.saveShortcutPreferences(draft)
    if (!res.ok) {
      setConflicts(res.conflicts ?? [res.error || '快捷键存在冲突'])
      message.error(res.error || '保存快捷键失败：存在重复绑定')
      return
    }
    setConflicts([])
    if (res.prefs) onShortcutsChange(res.prefs as ShortcutPreferences)
    message.success('快捷键配置已保存（重启后依然生效）')
  }

  const handleReset = async () => {
    const fresh = await window.dogsc.resetShortcutPreferences()
    setDraft(fresh)
    setConflicts([])
    onShortcutsChange(fresh)
    message.success('已恢复默认快捷键')
  }

  return (
    <Modal
      title="偏好设置"
      open={open}
      onCancel={onClose}
      footer={
        <Button type="primary" onClick={onClose}>完成</Button>
      }
      width={560}
    >
      <Tabs
        size="small"
        items={[
          {
            key: 'theme',
            label: '外观',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={12}>
                <Card size="small" title="界面外观主题">
                  <Space direction="vertical" size={8}>
                    <Segmented
                      value={themeMode}
                      onChange={v => onThemeModeChange(v as 'dark' | 'light')}
                      options={[
                        { value: 'dark', label: '深色主题（剪辑暗房）' },
                        { value: 'light', label: '浅色主题（明亮办公）' },
                      ]}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      主题偏好会自动保存并在下次启动恢复；切换界面主题只影响工作区外观，绝不改变画布渲染或导出成片像素。
                    </Text>
                  </Space>
                </Card>
              </Space>
            ),
          },
          {
            key: 'shortcuts',
            label: '快捷键',
            children: (
              <Space direction="vertical" style={{ width: '100%' }} size={8}>
                {conflicts.length > 0 && (
                  <Alert type="error" showIcon message="检测到快捷键冲突" description={conflicts.join('；')} />
                )}
                <Text type="secondary" style={{ fontSize: 12 }}>
                  点击输入框后直接按下新的组合键即可修改（输入框内输入文字时自动禁用单键快捷键防误触）。
                </Text>
                {(Object.keys(EDITOR_LABELS) as (keyof EditorShortcutMap)[]).map(key => (
                  <Space key={key} style={{ justifyContent: 'space-between', width: '100%' }}>
                    <Text>{EDITOR_LABELS[key]}</Text>
                    <Input
                      size="small"
                      style={{ width: 200 }}
                      readOnly
                      value={draft.editor[key]}
                      onKeyDown={e => {
                        e.preventDefault()
                        e.stopPropagation()
                        const combo = formatKeyCombo(e)
                        if (combo) {
                          setDraft(prev => ({ ...prev, editor: { ...prev.editor, [key]: combo } }))
                        }
                      }}
                    />
                  </Space>
                ))}
                <Space style={{ marginTop: 8 }}>
                  <Button size="small" type="primary" onClick={() => void handleSave()}>保存快捷键</Button>
                  <Button size="small" onClick={() => void handleReset()}>恢复默认</Button>
                </Space>
              </Space>
            ),
          },
        ]}
      />
    </Modal>
  )
}
