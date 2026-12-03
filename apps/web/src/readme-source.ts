/** The website displays the README from the branch that owns its environment. */
export type ReadmeEnvironment = 'development' | 'production';

const repository = 'https://github.com/Atripix-Design/ovelle';
const rawRepository = 'https://raw.githubusercontent.com/Atripix-Design/ovelle';

export function readmeSource(environment: ReadmeEnvironment) {
  const branch = environment === 'production' ? 'main' : 'development';
  return {
    branch,
    github: `${repository}/blob/${branch}/README.md`,
    raw: `${rawRepository}/${branch}/README.md`,
  };
}

/** Resolve repository-relative links against the exact branch being displayed. */
export function resolveReadmeLink(href: string, environment: ReadmeEnvironment): string | undefined {
  const { branch } = readmeSource(environment);
  if (href.startsWith('#')) return `${repository}/blob/${branch}/README.md${href}`;
  try {
    const url = new URL(href, `${repository}/blob/${branch}/`);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:' ? url.href : undefined;
  } catch { return undefined; }
}

/** Fetch on demand so a stale bundled copy is never presented as the GitHub README. */
export async function fetchReadme(environment: ReadmeEnvironment, signal?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch(readmeSource(environment).raw, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-cache' });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  const text = await response.text();
  if (!text.trim()) throw new Error('The GitHub README is empty');
  return text;
}

/** GitHub renders attachment URLs in their own paragraph as inline videos. */
export function isGitHubVideoAttachment(href: string): boolean {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.hostname === 'github.com' && /^\/user-attachments\/assets\/[a-f\d-]+\/?$/i.test(url.pathname) && !url.username && !url.password;
  } catch { return false; }
}

// GitHub's attachment URL needs a GitHub page to mint a signed video URL.
// Serve the identical public recording locally so anonymous visitors can play it.
export function readmeVideoSource(href: string): string | undefined {
  if (href === 'https://github.com/user-attachments/assets/084694bb-5ced-4bd9-ba7b-44d93e2df2c9') return '/media/ovelle-walkthrough.mp4';
  return undefined;
}
