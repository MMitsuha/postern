import { z } from 'zod'

export const syncUsernameLimit = 100
export const syncPasswordLimit = 1024
export const syncRegistrationPasswordMin = 12

export const syncCredentialsSchema = z.strictObject({
  username: z.string().trim().min(1, '请输入用户名。').max(syncUsernameLimit, `用户名最多 ${syncUsernameLimit} 个字符。`).regex(/^[^\p{Cc}]+$/u, '用户名不能包含控制字符。'),
  password: z.string().min(1, '请输入账号密码。').max(syncPasswordLimit, `账号密码最多 ${syncPasswordLimit} 个字符。`)
})

export const syncRegistrationSchema = syncCredentialsSchema.extend({
  password: syncCredentialsSchema.shape.password.min(syncRegistrationPasswordMin, `账号密码至少需要 ${syncRegistrationPasswordMin} 个字符。`)
})
