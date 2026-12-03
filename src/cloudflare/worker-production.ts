import { createHostedWorker } from './worker-hosted'

// Candidate only: wrangler.jsonc continues to bind production to worker.ts.
export default createHostedWorker('production', 'https://ovelle.org')
