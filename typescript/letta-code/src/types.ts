/*
 * Copyright 2025 Daytona Platforms Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

// Letta Code stream-json message type definitions (the subset this example uses)
export interface SystemMessage {
  type: 'system'
  subtype: 'init'
  agent_id?: string
}

export interface ToolCall {
  tool_call_id: string
  name?: string
  arguments?: string
}

export interface ToolCallMessage {
  type: 'message'
  message_type: 'tool_call_message'
  tool_call: ToolCall
}

export interface OtherMessage {
  type: 'message'
  message_type: 'assistant_message' | 'reasoning_message' | 'tool_return_message' | 'stop_reason' | 'usage_statistics'
}

export interface ErrorMessage {
  type: 'error'
  message: string
}

export interface ResultMessage {
  type: 'result'
  subtype: 'success' | 'interrupted' | 'error' | 'queued'
  result: string | null
}

export type LettaMessage = SystemMessage | ToolCallMessage | OtherMessage | ErrorMessage | ResultMessage
