import SwaggerUI from 'swagger-ui-dist/swagger-ui-es-bundle.js'
import '@ovelle/ui/styles.css'
import 'swagger-ui-dist/swagger-ui.css'
import './api-reference.css'
import { apiReference } from './api-reference-spec'

// Documentation only: disable browser execution of privileged and mutating calls.
SwaggerUI({ dom_id: '#api-reference', spec: apiReference, deepLinking: true, docExpansion: 'none', filter: true, supportedSubmitMethods: [], validatorUrl: null })
