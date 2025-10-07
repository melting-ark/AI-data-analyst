export interface Session {
  id: string;
  title: string;
  assistantId: string;
  threadId: string;
  
  // Legacy fields (keep for backward compatibility)
  fileId: string | null;
  fileName: string | null;
  
  // NEW: Individual file IDs for each data source
  rcsFileId: string | null;
  waFileId: string | null;
  
  token: string;
  tokenCreatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface Message {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

export interface AnalysisStep {
  type: 'planning' | 'code' | 'execution' | 'visualization' | 'summary' | 'error';
  content: string;
  timestamp: Date;
}

export interface StreamUpdate {
  type: 'text' | 'code' | 'image' | 'file' | 'error' | 'complete';
  content: string;
  metadata?: any;
}

// RCS Campaign Reports
export interface RCSCampaignReport {
  tid: number;
  no_of_rcs: number;
  recv_timestamp: string;
  rcs_data: string;
  campaign_name: string;
  status1: number;
  act_rcs: number;
  delivered_rcs: number;
  read_rcs: number;
  un_delivered_rcs: number;
}

export interface RCSCampaignReportsResponse {
  message: RCSCampaignReport[];
}

// WhatsApp Campaign Reports
export interface WACampaignReport {
  tid: number;
  no_of_wa: number;
  recv_timestamp: string;
  wa_data: string;
  campaign_name: string;
  status1: number;
  sent_wa: number;
  delivered_wa: number;
  read_wa: number;
  un_delivered_wa: number;
  template_name: string;
}

export interface WACampaignReportsResponse {
  campaigns: WACampaignReport[];
}

// Data source availability tracking
export interface DataSourceStatus {
  rcs: {
    available: boolean;
    fileId?: string;
    error?: string;
  };
  whatsapp: {
    available: boolean;
    fileId?: string;
    error?: string;
  };
}

export interface FetchResult {
  rcsFileId: string | null;
  waFileId: string | null;
  dataStatus: DataSourceStatus;
}