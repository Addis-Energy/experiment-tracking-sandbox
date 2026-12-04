import { apiClient } from './client'

/** One mineral phase at one timepoint: the shape of `XRDPhaseResponse`
 *  (backend/api/schemas/analysis.py). */
export interface XRDPhase {
  id: number
  mineral_name: string
  amount: number | null
  time_post_reaction_days: number | null
  measurement_date: string | null
  rwp: number | null
}

export interface PXRFReading {
  reading_no: string
  fe: number | null
  mg: number | null
  ni: number | null
  cu: number | null
  si: number | null
  co: number | null
  mo: number | null
  al: number | null
  ca: number | null
  ingested_at: string
}

export interface ExternalAnalysis {
  id: number
  sample_id: string | null
  experiment_id: string | null
  analysis_type: string
  analysis_date: string | null
  laboratory: string | null
}

export const analysisApi = {
  getXRD: (experimentId: string) =>
    apiClient.get<XRDPhase[]>(`/analysis/xrd/${experimentId}`).then((r) => r.data),

  listPXRF: (params?: { skip?: number; limit?: number }) =>
    apiClient.get<PXRFReading[]>('/analysis/pxrf', { params }).then((r) => r.data),

  getExternal: (experimentId: string) =>
    apiClient.get<ExternalAnalysis[]>(`/analysis/external/${experimentId}`).then((r) => r.data),
}
