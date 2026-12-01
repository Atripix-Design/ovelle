type Method = 'get' | 'post' | 'patch' | 'head'
type Exposure = 'external' | 'internal'
interface Entry { path: string; methods: Method[]; summary: string; exposure: Exposure; availability: string; tag: string }
const entries: Entry[] = []
const add = (path: string, methods: Method[], summary: string, exposure: Exposure, availability: string, tag: string) => entries.push({ path, methods, summary, exposure, availability, tag })
const both = 'Development and production Worker configuration.'
const dev = 'Development Worker only; availability depends on configuration and deployment. Production does not route this endpoint.'
const internal = 'Backend adapter implemented; not admitted by the configured public Workers.'
add('/api/v1/releases', ['get'], 'Desktop release catalog', 'external', both, 'Website')
add('/api/v1/download-email', ['post'], 'Email a desktop download link', 'external', both, 'Website')
add('/api/releases', ['get'], 'Legacy release catalog alias', 'external', both, 'Website')
add('/api/download-email', ['post'], 'Legacy download email alias', 'external', both, 'Website')
add('/health', ['get'], 'Worker and D1 health', 'external', both, 'Operations')
add('/downloads/{filename}', ['get','head'], 'Legacy R2 installer download', 'external', both, 'Operations')
const auth = (path: string, methods: Method[], summary: string, live = true) => add('/api/v1/'+path, methods, summary, 'internal', live ? dev : internal, 'Authentication')
auth('auth/prelogin',['get'],'Begin browser authentication')
auth('auth/enrollment',['get'],'Read enrollment state')
for (const action of ['contact','confirm']) auth('auth/enrollment/'+action,['post'],'Enrollment '+action)
for (const provider of ['google','microsoft']) for (const action of ['start','callback','link','recovery']) auth(`auth/oidc/${provider}/${action}`, [action === 'callback' ? 'get' : 'post'], `${provider} OIDC ${action}`, ['start','callback'].includes(action))
for (const action of ['start','link','callback','enrollment','enrollment/contact','enrollment/confirm']) auth('auth/saml/'+action,[action === 'enrollment' ? 'get':'post'],'SAML '+action, action !== 'link')
for (const action of ['register','login','step-up']) for (const phase of ['start','finish']) auth(`auth/passkeys/${action}/${phase}`,['post'],`Passkey ${action}: ${phase}`, action !== 'login')
for (const flow of ['login','signup','reset']) for (const phase of (flow === 'login' ? ['start','status','finish'] : ['start','status','confirm','registration','proof','finish'])) auth(`auth/password/${flow}/${phase}`,[phase === 'status' ? 'get':'post'],`Password ${flow}: ${phase}`)
auth('auth/recovery/codes',['get','post'],'Recovery code status and replacement',false)
auth('auth/recovery/consume',['post'],'Consume a recovery code',false)
auth('auth/session/rotate',['post'],'Rotate browser session',false)
for (const part of ['requests','exchange','approve']) auth('auth/desktop/'+part,['post'],'Desktop sign-in '+part)
for (const native of [false,true]) {
 const prefix = native ? 'native/' : ''
 auth(prefix+'me',['get'],native ? 'Native current account' : 'Browser current account')
 for (const action of ['logout','logout-all']) auth(prefix+'auth/'+action,['post'],`${native?'Native':'Browser'} ${action}`,!native || action !== 'logout-all')
}
const orgRoutes: Array<[string,Method[],string,boolean]> = [
 ['/organizations',['post'],'Create organization',true], ['/me/organizations',['get'],'List accessible organizations',true],
 ['/organizations/{organizationId}',['get','patch'],'Organization details and settings',true],
 ...['programs','locations'].flatMap(name => [[`/organizations/{organizationId}/${name}`,['get','post'],`List or create ${name}`,true],[`/organizations/{organizationId}/${name}/{resourceId}`,['get','patch'],`${name} details and updates`,true]] as Array<[string,Method[],string,boolean]>),
 ...['policies','audit'].map(name => [`/organizations/{organizationId}/${name}`,['get'],`Organization ${name}`,false] as [string,Method[],string,boolean]),
 ['/organizations/{organizationId}/event-drafts',['get'],'List event drafts',true],
 ['/organizations/{organizationId}/volunteers',['get','post'],'List or create volunteers',true],
 ['/organizations/{organizationId}/volunteers/search',['post'],'Search volunteers',true],
 ['/organizations/{organizationId}/volunteers/{personId}',['get','patch'],'Volunteer details and updates',true],
 ['/organizations/{organizationId}/volunteer-schedule',['get','post'],'Schedule and create occurrences',true],
 ['/organizations/{organizationId}/volunteer-readiness',['get','post'],'Readiness and opening requests',true],
 ['/organizations/{organizationId}/volunteer-readiness/decision',['post'],'Decide readiness',true],
 ['/organizations/{organizationId}/volunteer-readiness/evidence',['get','post'],'Read or record readiness evidence',true],
 ['/organizations/{organizationId}/volunteer-hours',['get'],'Hours review queue',true],
 ['/organizations/{organizationId}/volunteer-service-history',['get'],'Volunteer service history',true],
 ['/organizations/{organizationId}/volunteer-corrections',['get'],'List corrections',true],
 ['/organizations/{organizationId}/volunteer-corrections/{correctionId}/resolve',['post'],'Resolve correction',true],
 ['/organizations/{organizationId}/volunteer-occurrences/{occurrenceId}',['get','patch'],'Occurrence details and updates',true],
 ...(['roster','roles','publish','waitlist'] as const).map(name => [`/organizations/{organizationId}/volunteer-occurrences/{occurrenceId}/${name}`,name==='roster'?['get']:name==='waitlist'?['get','post']:['post'],`Occurrence ${name}`,true] as [string,Method[],string,boolean]),
 ['/organizations/{organizationId}/volunteer-occurrences/{occurrenceId}/roles/{roleId}/criteria',['post'],'Create role criterion',true],
 ['/organizations/{organizationId}/volunteer-assignments',['post'],'Create assignment',true],
 ['/organizations/{organizationId}/volunteer-walk-ins',['post'],'Register walk-in',false],
 ...['check-in','check-out','hours','cancel','presence','corrections'].map(name => [`/organizations/{organizationId}/volunteer-assignments/{assignmentId}/${name}`,['post'],`Assignment ${name}`,true] as [string,Method[],string,boolean]),
 ...['review','history','clarification'].map(name => [`/organizations/{organizationId}/volunteer-hours/{submissionId}/${name}`,[name==='history'?'get':'post'],`Hours ${name}`,true] as [string,Method[],string,boolean]),
 ...['offers','withdraw'].map(name => [`/organizations/{organizationId}/volunteer-waitlist/{waitlistId}/${name}`,['post'],`Waitlist ${name}`,true] as [string,Method[],string,boolean]),
 ...['confirm','withdraw'].map(name => [`/organizations/{organizationId}/volunteer-offers/{offerId}/${name}`,['post'],`Offer ${name}`,true] as [string,Method[],string,boolean]),
 ['/invitations/preview',['get'],'Preview staff invitation',false], ['/invitations/accept',['post'],'Accept staff invitation',false],
 ['/organizations/{organizationId}/invitations',['get','post'],'List or create staff invitations',false], ['/organizations/{organizationId}/invitations/{invitationId}',['get'],'Invitation details',false],
 ...['resend','revoke'].map(name => [`/organizations/{organizationId}/invitations/{invitationId}/${name}`,['post'],`${name} invitation`,false] as [string,Method[],string,boolean]),
 ['/organizations/{organizationId}/memberships',['get'],'List memberships',false], ['/organizations/{organizationId}/memberships/{membershipId}',['get'],'Membership details',false],
 ['/organizations/{organizationId}/memberships/{membershipId}/grants',['patch'],'Update staff grants',false], ['/organizations/{organizationId}/memberships/{membershipId}/volunteer-grants',['get','patch'],'Read or update volunteer grants',false], ['/organizations/{organizationId}/memberships/{membershipId}/revoke',['post'],'Revoke membership',false],
 ['/organizations/{organizationId}/ownership-transfer',['post'],'Request ownership transfer',false], ['/organizations/{organizationId}/ownership-transfer/{transferId}',['get'],'Ownership transfer details',false],
 ...['accept','revoke'].map(name => [`/organizations/{organizationId}/ownership-transfer/{transferId}/${name}`,['post'],`${name} ownership transfer`,false] as [string,Method[],string,boolean]),
]
for (const [path,methods,summary,nativeDev] of orgRoutes) for (const native of [false,true]) add('/api/v1'+(native?'/native':'')+path,methods,summary,'internal',native && nativeDev ? dev : internal,native ? 'Application · native' : 'Application · browser')

const paths: Record<string, Record<string, Record<string, unknown>>> = {}
for (const entry of entries) for (const method of entry.methods) {
 const parameters = [...entry.path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type:'string' } }))
 const description = `**${entry.exposure === 'external' ? 'External / public' : 'Internal application API'}**. ${entry.availability}\n\n${entry.exposure === 'internal' ? 'Authentication, authorization, origin and CSRF rules apply as appropriate. See the linked architecture documentation for request fields and prerequisites.' : 'See the linked source for exact request and response behavior.'}`
 ;(paths[entry.path] ??= {})[method] = { tags:[entry.tag], summary:entry.summary, description, parameters, responses:{ default:{ description:'See source and architecture documentation for the endpoint response contract.' } } }
}
// The public web endpoints have stable, explicitly described wire contracts.
for (const route of ['/api/v1/download-email', '/api/download-email']) {
 const operation = paths[route].post
 operation.requestBody = { required:true, content:{ 'application/json':{ schema:{ type:'object', required:['email'], properties:{ email:{ type:'string', format:'email', maxLength:254 } } } } } }
 operation.responses = { '200':{ description:'Delivery acknowledged', content:{ 'application/json':{ schema:{ type:'object', properties:{ sent:{ type:'boolean', enum:[true] } } } } } }, '400':{ description:'Invalid email address or request' }, '403':{ description:'Cross-origin request rejected' }, '413':{ description:'Request too large' }, '415':{ description:'Expected JSON' }, '429':{ description:'Request limit reached' }, '503':{ description:'Delivery unavailable' } }
}
for (const route of ['/api/v1/releases', '/api/releases']) paths[route].get.responses = { '200':{ description:'Release catalog', content:{ 'application/json':{ schema:{ type:'object', properties:{ tag:{ type:'string', nullable:true }, releases:{ type:'array', items:{ type:'object' } } } } } } }, '503':{ description:'Release catalog unavailable' } }
paths['/health'].get.responses = { '200':{ description:'Worker and D1 health', content:{ 'application/json':{ schema:{ type:'object', properties:{ application:{ type:'string' }, environment:{ type:'string' }, database:{ type:'boolean' } } } } } } }
export const apiReference = {
 openapi:'3.0.3', info:{title:'Ovelle API reference',version:'1',description:`Reference inventory of implemented HTTP routes. **Unlisted does not mean private.** Internal identifies intended consumers, not an access control.\n\nThe documentation describes https://dev.ovelle.org and https://ovelle.org. Development and production exposure differs; backend-only entries are not enabled just because they appear here. Request and response schemas are not yet comprehensively specified. Consult the source and [architecture documentation](https://github.com/Atripix-Design/ovelle/tree/development/docs/architecture).\n\nDesktop preload interfaces are Electron IPC, not public HTTP: ovelleWorkflow (signIn, enterGuest, signOut, status, request), ovelleDownloads (loadReleases, emailLink), ovelleDemoAuth (authorize, cancel), ovelleDemo (start, stop, request), and ovelleWindowChrome (onFullScreenChange, macOS only). See apps/desktop/src/preload/index.ts for their contracts and availability. External integrations include GitHub Releases, Cloudflare Email Sending, Turnstile, and configured identity providers. R2 and D1 are Worker bindings, not client-facing APIs.`},
 servers:[{url:'https://dev.ovelle.org',description:'Development'},{url:'https://ovelle.org',description:'Production'}],paths,
}
