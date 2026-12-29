import { FastifyInstance } from 'fastify'
import { sendError, sendOk } from '../http'
import { getLatestSnapshot, refreshExchangeRates, snapshotDto } from '../services/exchange-rate.service'

export async function exchangeRateRoutes(app: FastifyInstance) {
  app.get('/exchange-rates/latest', async (_, reply) => {
    const snapshot = await getLatestSnapshot()
    return sendOk(reply, snapshot)
  })

  app.post('/exchange-rates/refresh', async (_, reply) => {
    try {
      return sendOk(reply, snapshotDto(await refreshExchangeRates(undefined, _.locale)))
    } catch {
      return sendError(reply, 500, 'refresh_failed', 'api.errors.exchangeRates.refreshFailed', undefined, {
        locale: _.locale
      })
    }
  })
}
