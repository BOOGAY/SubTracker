import type { FastifyReply, FastifyRequest } from 'fastify'
import { sendError } from '../http'
import { isRestoringSettings } from '../services/subtracker-backup.service'

// A client can lose the commit response while the server is still staging
// files. Do not give its recovery read an editable pre-restore snapshot.
export async function requireStableSettings(_request: FastifyRequest, reply: FastifyReply) {
  if (isRestoringSettings()) {
    return sendError(reply, 409, 'subtracker_restore_busy', 'api.errors.imports.subtrackerRestoreBusy')
  }
}
