import { File, FileText, Image } from 'lucide-react'

/** Decorative: the file name beside it carries the type. */
export function FileTypeIcon({ mimeType, className }: { mimeType: string; className?: string }) {
  const Icon = mimeType.startsWith('image/')
    ? Image
    : mimeType === 'application/pdf'
      ? FileText
      : File
  return <Icon aria-hidden className={className} />
}
