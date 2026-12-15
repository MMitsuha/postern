import { expect, it } from 'vitest'
import { createWorkspace } from '../src/shared/defaults'
import { hostSchema } from '../src/shared/schema'
import { applyHostBatch } from '../src/shared/host-batch'
import { applyHostEdit } from '../src/shared/edit'

const a = hostSchema.parse({id:'a', name:'a', address:'a', port:22, username:'a', group:'A', identityId:'', note:'', favorite:false})
const b = { ...a, id:'b', proxyJumpId:'a' }
it('updates only requested fields and rejects a stale batch atomically', () => {
  const workspace = { ...createWorkspace(), hosts:[a,b] }
  expect(() => applyHostBatch(workspace,[a,{...b, port:77}],{kind:'edit',changes:{group:'B'}})).toThrow()
  expect(workspace.hosts).toEqual([a,b])
  applyHostBatch(workspace,[a,b],{kind:'edit',changes:{group:'B',favorite:true}})
  expect(workspace.hosts).toEqual([a,b].map(h=>({...h, group:'B',favorite:true})))
})
it('does not allow deleting a gateway still in use, but permits removing the whole group', () => {
  const workspace = { ...createWorkspace(), hosts:[a,b] }
  expect(() => applyHostBatch(workspace,[a],{kind:'delete'})).toThrow()
  applyHostBatch(workspace,[a,b],{kind:'delete'})
  expect(workspace.hosts).toEqual([])
})
it('only a fresh single-host edit can clear a route conflict', () => {
  const review = {...a, routeReview:true as const}
  const workspace = { ...createWorkspace(), hosts:[review] }
  expect(() => applyHostEdit(workspace,{...a, favorite:true},a)).toThrow()
  applyHostBatch(workspace,[review],{kind:'edit',changes:{group:'B'}})
  expect(workspace.hosts[0].routeReview).toBe(true)
  applyHostEdit(workspace,{...a, group:'B'},workspace.hosts[0])
  expect(workspace.hosts[0].routeReview).toBeUndefined()
})
