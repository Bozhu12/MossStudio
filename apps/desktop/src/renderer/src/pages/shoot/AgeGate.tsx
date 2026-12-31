import { useState } from 'react'
import { Button, Modal, useToast } from '../../components/ui'

/**
 * One-time 18+ confirmation before 安全模式 (`shootSfwOnly`) can be turned off.
 * Controlled via props so two mounted pages never open the same modal twice.
 */
export function AgeGate({
  open,
  onClose,
  onConfirm,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => Promise<void>
}): React.JSX.Element {
  const toast = useToast()
  const [saving, setSaving] = useState(false)

  async function confirm(): Promise<void> {
    setSaving(true)
    try {
      await onConfirm()
      onClose()
    } catch (error) {
      toast.push(error instanceof Error ? error.message : '没有保存设置，请重试', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      title="年龄确认"
      onClose={() => {
        if (!saving) onClose()
      }}
      width="max-w-md"
      footer={
        <>
          <Button tone="ghost" size="md" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button tone="primary" size="md" data-dialog-initial-focus disabled={saving} onClick={() => void confirm()}>
            我已满 18 岁
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <p className="text-control text-ink">部分素材仅适合成年人。请确认你已满 18 岁。</p>
        <p className="text-caption text-ink-2">确认后不再重复询问。你可以随时在「快速出片」页面重新打开安全模式。</p>
      </div>
    </Modal>
  )
}
