export type OrchRunStatus =
  | 'pending'
  | 'running'
  | 'waiting_gate'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | string

export type OrchTaskStatus =
  | 'pending'
  | 'ready'
  | 'dispatched'
  | 'blocked'
  | 'completed'
  | 'failed'
  | 'circuit_broken'

export type OrchGateStatus = 'pending' | 'resolved' | 'timeout'

export type OrchMessageType =
  | 'worker_done'
  | 'heartbeat'
  | 'escalation'
  | 'question'
  | 'decision_gate'
  | 'status'

export type OrchMessagePriority = 'normal' | 'high' | 'urgent'

export type OrchMessageDeliveryStatus = 'outstanding' | 'acknowledged' | 'fenced'

export interface OrchRun {
  id: string
  runId: string
  itemId: number | string | null
  objective: string
  status: OrchRunStatus
  consumerGeneration: number
  coordinatorBotId?: string | null
  summary?: string | null
  error?: string | null
  createdAt?: string
  updatedAt?: string
  completedAt?: string | null
  // snake_case 兼容字段
  run_id?: string
  item_id?: number | string | null
  consumer_generation?: number
  coordinator_bot_id?: string | null
  created_at?: string
  updated_at?: string
  completed_at?: string | null
}

export interface OrchTask {
  id: string
  taskId: string
  runId: string
  taskKey: string
  title: string
  description?: string
  botId?: string | null
  status: OrchTaskStatus
  dependsOn: string[]
  activeDispatchId?: string | null
  attemptCount: number
  maxAttempts: number
  lastHeartbeatAt?: string | null
  error?: string | null
  resultSummary?: string | null
  createdAt?: string
  updatedAt?: string
  // snake_case 兼容字段
  task_id?: string
  run_id?: string
  task_key?: string
  bot_id?: string | null
  depends_on?: string[]
  depends_on_json?: string | string[]
  active_dispatch_id?: string | null
  attempt_count?: number
  max_attempts?: number
  last_heartbeat_at?: string | null
  result_summary?: string | null
  created_at?: string
  updated_at?: string
}

export interface OrchGateOption {
  label: string
  value: string
  description?: string
}

export interface OrchGate {
  id: string
  gateId: string
  runId: string
  taskId?: string | null
  title: string
  question: string
  status: OrchGateStatus
  options: OrchGateOption[]
  resolution?: string | null
  resolvedBy?: string | null
  deadlineAt?: string | null
  createdAt?: string
  resolvedAt?: string | null
  // snake_case 兼容字段
  gate_id?: string
  run_id?: string
  task_id?: string | null
  options_json?: string | unknown[]
  resolved_by?: string | null
  deadline_at?: string | null
  created_at?: string
  resolved_at?: string | null
}

export interface OrchMessage {
  id: string
  messageId: string
  runId: string
  taskId?: string | null
  type: OrchMessageType
  priority: OrchMessagePriority
  deliveryStatus: OrchMessageDeliveryStatus
  fromActor?: string | null
  toActor?: string | null
  summary?: string
  payload?: Record<string, unknown> | string | null
  createdAt?: string
  // snake_case 兼容字段
  message_id?: string
  run_id?: string
  task_id?: string | null
  message_type?: OrchMessageType
  delivery_status?: OrchMessageDeliveryStatus
  from_actor?: string | null
  to_actor?: string | null
  payload_json?: string | Record<string, unknown> | null
  created_at?: string
}

export interface OrchRunDetail {
  run: OrchRun
  tasks: OrchTask[]
  gates: OrchGate[]
  messages: OrchMessage[]
}
