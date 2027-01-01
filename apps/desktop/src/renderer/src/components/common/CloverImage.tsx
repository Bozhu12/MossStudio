import type { ImgHTMLAttributes } from 'react'
import { useCloverSrc } from '../../lib/clover'

export function CloverImage({
  path,
  seq,
  ...props
}: { path: string; seq?: number } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>): React.JSX.Element {
  const src = useCloverSrc(path, seq)
  return <img src={src} {...props} />
}
