import type { ImgHTMLAttributes } from 'react'
import { useCloverPictureSrc, useCloverSrc } from '../../lib/clover'

export function CloverPicture({
  src,
  seq,
  ...props
}: { src: string | undefined; seq?: number } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>): React.JSX.Element {
  const resolved = useCloverPictureSrc(src, seq)
  return <img src={resolved} {...props} />
}

export function CloverImage({
  path,
  seq,
  ...props
}: { path: string; seq?: number } & Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'>): React.JSX.Element {
  const src = useCloverSrc(path, seq)
  return <img src={src} {...props} />
}
