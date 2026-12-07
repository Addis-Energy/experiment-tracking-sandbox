import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}))

import { bulkUploadsApi, UPLOAD_TIMEOUT_MS } from '../bulkUploads'
import { apiClient } from '../client'

const file = new File(['x'], 'master.xlsx')

describe('bulk upload timeout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} })
  })

  it('outlasts the 30 s shared client timeout and sits just past Azure’s ~230 s cut-off', () => {
    expect(UPLOAD_TIMEOUT_MS).toBe(240_000)
  })

  it.each([
    ['master results', () => bulkUploadsApi.uploadMasterResults(file)],
    ['ICP-OES', () => bulkUploadsApi.uploadIcpOes(file)],
    ['new experiments', () => bulkUploadsApi.uploadNewExperiments(file, { dryRun: true })],
    ['experiment deletion', () => bulkUploadsApi.uploadExperimentDeletion(file)],
  ])('%s upload passes the long timeout', async (_label, call) => {
    await call()
    const config = vi.mocked(apiClient.post).mock.calls[0][2]
    expect(config).toMatchObject({
      timeout: UPLOAD_TIMEOUT_MS,
      headers: { 'Content-Type': 'multipart/form-data' },
    })
  })
})
