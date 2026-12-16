import { z } from 'zod'
import { hostSchema } from './schema'
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u)
const text = z.string().trim().max(4096)
export const modelSchema = z.strictObject({
  endpoint: text.min(1),
  model: name,
  apiKey: text,
  prompt: text.min(1),
  analysis:z.boolean().optional(),
  format: z.enum(['chat', 'ollama']),
  shell: z.enum(['POSIX', 'PowerShell'])
})
export type ModelInput = z.infer<typeof modelSchema>
export const providerSchema = z.strictObject({
  provider: z.enum(['aliyun', 'aws', 'digitalocean']),
  account: z
    .string()
    .trim()
    .max(48)
    .regex(/^[\p{L}\p{N}_ .-]*$/u)
    .optional(),
  region: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,40}(?:[,，]\s*[a-z0-9-]{1,40}){0,11}$/),
  accessId: text,
  secret: text.min(1),
  token: text,
  privateIp: z.boolean(),
  username: name
})
export const cloudAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('remove'), id: z.string().uuid() }),
  z.strictObject({ op: z.literal('check'), id: z.string().uuid() }),
  z.strictObject({
    op: z.literal('apply'),
    id: z.string().uuid(),
    host: z.string(),
    before: hostSchema.shape.address,
    after: hostSchema.shape.address
  })
])
export type CloudAction = z.infer<typeof cloudAction>
export type Finding = { host: string; name: string; before: string; after?: string; status: string }
export type ImportState = {
  enabled: boolean
  note: string
  jobs: Array<{ id: string; label: string; note: string; findings: Finding[] }>
}
export type Provider = z.infer<typeof providerSchema>
export const candidateSchema = hostSchema
  .pick({ name: true, address: true, username: true, group: true })
  .extend({ sourceId: z.string().min(1).max(200) })
export type Candidate = z.infer<typeof candidateSchema>
export const peripheralSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('telnet'), address: hostSchema.shape.address, port: hostSchema.shape.port }),
  z.strictObject({
    kind: z.literal('serial'),
    path: z.string().min(1).max(512),
    baudRate: z.number().int().min(50).max(4000000),
    dataBits: z.union([z.literal(7), z.literal(8)]),
    stopBits: z.union([z.literal(1), z.literal(2)]),
    parity: z.enum(['none', 'even', 'odd']),
    rtscts: z.boolean()
  })
])
export type Peripheral = z.infer<typeof peripheralSchema>
export const ioSchema = z.strictObject({
  id: z.string().uuid(),
  target: peripheralSchema,
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(300)
})
