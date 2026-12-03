import { Children, isValidElement } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { isGitHubVideoAttachment, readmeSource, readmeVideoSource, resolveReadmeLink, type ReadmeEnvironment } from './readme-source'

type Props = { markdown: string; environment: ReadmeEnvironment }

/** Renders GitHub-flavored Markdown as React elements; raw HTML is not executed. */
export function ReadmeContent({ markdown, environment }: Props) {
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a: ({ href, children }) => {
      const safeHref = href && resolveReadmeLink(href, environment)
      return safeHref ? <a href={safeHref} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>
    },
    img: ({ src, alt }) => {
      if (!src) return null
      const base = new URL('.', readmeSource(environment).raw)
      let url: URL
      try { url = new URL(src, base) } catch { return null }
      return url.protocol === 'https:' ? <img src={url.href} alt={alt ?? ''} loading="lazy"/> : null
    },
    p: ({ children }) => {
      // GitHub renders an attachment URL alone in its own paragraph as a video.
      const meaningful = Children.toArray(children).filter(child => typeof child !== 'string' || child.trim())
      const link = meaningful.length === 1 && isValidElement<{ href?: string }>(meaningful[0]) ? meaningful[0] : null
      const url = link?.props.href
      if (url && isGitHubVideoAttachment(url)) {
        const source = readmeVideoSource(url)
        return source ? <video controls preload="metadata" src={source} /> : <p>Watch this recording in the GitHub README.</p>
      }
      return <p>{children}</p>
    },
  }}>{markdown}</ReactMarkdown>
}
