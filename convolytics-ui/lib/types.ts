export type ProviderCatalog = {
  llm: Record<string, string[]>;
  embedding: Record<string, string[]>;
};

export type ProviderHealth = {
  provider_type: string;
  provider_name: string;
  model_name: string;
  status: string;
  success: number | boolean;
  checked_at: string;
  last_error?: string | null;
  notes?: string | null;
};

export type Conversation = {
  id: number;
  filename: string;
  uploaded_at: string;
};

export type Project = {
  id: number;
  name: string;
  conversation_id: number;
  llm_provider: string;
  llm_model: string;
  embed_provider: string;
  embed_model: string;
  status: string;
  progress: number;
  created_at: string;
};

export type ProjectStatus = Project & {
  logs: { log_message: string; timestamp: string }[];
};

export type ChatSession = {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
};

export type QAItem = {
  question: string;
  answer: {
    answer?: unknown;
    bottom_line?: unknown;
    confidence?: string;
  };
};

export type UsageSummary = {
  overall: {
    total_cost: number;
    total_tokens: number;
    project_count: number;
    operation_count: number;
  };
  by_project: { project_name: string; total_cost: number; total_tokens: number }[];
  by_model: { model_name: string; total_cost: number; total_tokens: number }[];
  by_operation: { operation: string; total_cost: number; total_tokens: number }[];
};

export type ProjectUsage = {
  total_cost: number;
  total_tokens: number;
  operations: { operation: string; total_cost: number; total_tokens: number; calls: number }[];
};
