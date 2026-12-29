import { PrismaClient } from '@prisma/client'
import { seedEmptyDatabase } from './seed-data'

const prisma = new PrismaClient()

seedEmptyDatabase(prisma)
  .then(created => console.log(created ? 'Seed completed.' : 'Existing data found. Seed skipped.'))
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
