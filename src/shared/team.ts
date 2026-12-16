import { z } from 'zod'
import { hostSchema, snippetSchema, secretSchema } from './schema'

const id = z.string().uuid()
const key = z.string().regex(/^[a-f0-9]{64}$/)
const box = z
  .string()
  .min(40)
  .max(600000)
  .regex(/^[A-Za-z0-9+/]+=*$/)
const name = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u)
const revision = z.number().int().positive()
const role = z.enum(['editor', 'viewer'])
export const memberSchema = z.strictObject({ username: name, key, role: z.enum(['owner', 'editor', 'viewer']) })
export type Member = z.infer<typeof memberSchema>
export const assetSchema = z.discriminatedUnion('kind', [
  hostSchema
    .pick({ name: true, address: true, port: true, username: true, group: true })
    .extend({ kind: z.literal('host') })
    .strict(),
  snippetSchema
    .omit({ id: true })
    .extend({ kind: z.literal('snippet') })
    .strict()
])
export type Asset = z.infer<typeof assetSchema>
export const credentialSchema = z.strictObject({ asset: assetSchema, secret: secretSchema.strict() })
const envelope = z.strictObject({ sender: key, box })
export type Envelope = z.infer<typeof envelope>
export const itemSchema = z.strictObject({
  id,
  kind: z.enum(['host', 'snippet']),
  data: envelope,
  secret: envelope.optional(),
  granted: z.array(key)
})
const roomSchema = z.strictObject({
  id,
  team: id,
  name,
  owner: key,
  guests: z.array(key),
  control: key.nullable(),
  cols: z.number(),
  rows: z.number()
})
export type RoomInfo = z.infer<typeof roomSchema>
const change = z.object({ version: revision, actor: name, action: z.string(), time: z.number(), count: z.number() })
export const viewSchema = z.strictObject({
  id,
  name,
  revision,
  members: z.array(memberSchema),
  items: z.array(itemSchema),
  history: z.array(change).optional(),
  rooms: z.array(roomSchema)
})
export type TeamWire = z.infer<typeof viewSchema>
export type SharedItem = { id: string; asset: Asset; available: boolean; granted: string[] }
export type TeamView = Omit<TeamWire, 'items'> & { items: SharedItem[]; me: string }
export const summary = z.strictObject({ id, name })
export const summaries = z.array(summary)
export const roomState = z.strictObject({
  ack: id.optional(),
  gap: z.boolean().optional(),
  epoch: z.number().int().nonnegative().optional(),
  control: key.nullable(),
  events: z.array(z.object({ seq: revision, box, from: key })),
  cols: z.number(),
  rows: z.number()
})
const boxes = z.record(key, box)
const edit = { team: id, revision }
const replacement = z.strictObject({ id, kind: z.enum(['host', 'snippet']), data: boxes, secrets: boxes })
export const snapshot = z.array(itemSchema).max(500)
export const ops = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('replace'), ...edit, row: replacement }),
  z.strictObject({ op: z.literal('snapshot'), team: id, version: revision }),
  z.strictObject({ op: z.literal('restore'), ...edit, version: revision, items: z.array(replacement).max(500) }),
  z.strictObject({ op: z.literal('register'), key }),
  z.strictObject({ op: z.literal('create'), name }),
  z.strictObject({ op: z.literal('lookup'), team: id, username: name }),
  z.strictObject({ op: z.literal('view'), team: id }),
  z.strictObject({ op: z.literal('invite'), ...edit, key, role, data: z.record(id, box) }),
  z.strictObject({ op: z.literal('member'), ...edit, key, role: role.nullable() }),
  z.strictObject({
    op: z.literal('put'),
    ...edit,
    id,
    kind: z.enum(['host', 'snippet']),
    data: boxes,
    secret: box.optional()
  }),
  z.strictObject({ op: z.literal('remove'), ...edit, id }),
  z.strictObject({ op: z.literal('grant'), ...edit, id, key, secret: box.nullable() }),
  z.strictObject({ op: z.literal('delete'), ...edit }),
  z.strictObject({
    op: z.literal('start'),
    ...edit,
    id,
    name,
    invites: boxes,
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(300)
  }),
  z.strictObject({ op: z.literal('join'), team: id, id }),
  z.strictObject({ op: z.literal('stop'), team: id, id }),
  z.strictObject({ op: z.literal('control'), team: id, id, key: key.nullable() }),
  z.strictObject({
    op: z.literal('tick'),
    team: id,
    id,
    after: z.number().int().nonnegative(),
    packet: id.optional(),
    epoch: z.number().int().nonnegative().optional(),
    box: box.optional(),
    cols: z.number().int().min(1).max(500).optional(),
    rows: z.number().int().min(1).max(300).optional()
  })
])
export type TeamOp = z.infer<typeof ops>
export const clientOp = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('edit'), ...edit, id, asset: assetSchema, identity: z.string().max(100).optional() }),
  z.strictObject({ op: z.literal('restore'), ...edit, version: revision }),
  z.strictObject({ op: z.literal('create'), name }),
  z.strictObject({ op: z.literal('view'), team: id }),
  z.strictObject({ op: z.literal('member'), ...edit, key, role: role.nullable() }),
  z.strictObject({ op: z.literal('remove'), ...edit, id }),
  z.strictObject({ op: z.literal('delete'), ...edit }),
  z.strictObject({ op: z.literal('control'), team: id, id, key: key.nullable() }),
  z.strictObject({ op: z.literal('stop'), team: id, id }),
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('add'), ...edit, username: name, role }),
  z.strictObject({
    op: z.literal('publish'),
    ...edit,
    source: z.string().min(1).max(100),
    kind: z.enum(['host', 'snippet']),
    credential: z.boolean()
  }),
  z.strictObject({ op: z.literal('allow'), ...edit, id, key, enabled: z.boolean() }),
  z.strictObject({
    op: z.literal('share'),
    ...edit,
    sessionId: id,
    guests: z.array(key).min(1).max(30),
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(300)
  })
])
export type TeamAction = Extract<
  z.infer<typeof clientOp>,
  {
    op:
      | 'edit'
      | 'restore'
      | 'list'
      | 'create'
      | 'view'
      | 'member'
      | 'remove'
      | 'delete'
      | 'control'
      | 'stop'
      | 'add'
      | 'publish'
      | 'allow'
      | 'share'
  }
>
export const teamTargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('room'), team: id, id }),
  z.strictObject({ kind: z.literal('shared'), team: id, id, asset: assetSchema })
])
export type TeamTarget = z.infer<typeof teamTargetSchema>
export const teamOpen = z.strictObject({
  sessionId: id,
  target: teamTargetSchema,
  password: z.string().max(10000).optional(),
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(300)
})
export type TeamOpen = z.infer<typeof teamOpen>
export type TeamResult = { list?: { id: string; name: string }[]; view?: TeamView }
export const joinResult = z.object({ info: roomSchema, invite: box })
