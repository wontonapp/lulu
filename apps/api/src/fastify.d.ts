import type { Accounts } from './auth.js'
import type { ApiConfig } from './config.js'
import type { Db } from './db.js'
import type { TaskManager } from './tasks.js'
import type { ConnectorService } from './connectors/service.js'
import type { ConnectorStore } from './connectors/store.js'
import type { ModelService } from './models/service.js'
import type { ModelStore } from './models/store.js'
import type { UserEvents } from './user-events.js'

declare module 'fastify' {
  interface FastifySchema { 'x-cost-credits'?: number; 'x-role'?: 'admin' }
  interface FastifyInstance {
    atelier: { db: Db; tasks: TaskManager; config: ApiConfig; accounts: Accounts; connectors: ConnectorService; connectorStore: ConnectorStore; models: ModelService; modelStore: ModelStore; userEvents: UserEvents }
  }
}
