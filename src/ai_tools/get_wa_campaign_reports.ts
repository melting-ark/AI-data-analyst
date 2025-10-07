import { WACampaignReportsResponse } from '../types';

/**
 * Fetch campaign reports from RCS API
 * @param token - Authentication token for RCS API
 * @returns JSON string of campaign reports
 */
export async function getwaCampaignReports(token: string): Promise<string> {
  console.log(`\n📊 [CAMPAIGN REPORTS] Fetching reports...`);
  
  try {
    const response = await fetch('https://hub.telinfy.com/wawebapi/api/whatsapp/campaigns', {
      method: "GET",
      headers: {
        "token_rcs": token,
        "Content-Type": "application/json",
      }
    });

    if (!response.ok) {
      console.error(`❌ [CAMPAIGN REPORTS] HTTP Error: ${response.status}`);
      throw new Error(`Failed to fetch campaign reports: ${response.statusText}`);
    }

    const data: WACampaignReportsResponse = await response.json() as WACampaignReportsResponse;
    
    console.log(`✅ [CAMPAIGN REPORTS] Fetched ${data.campaigns?.length || 0} reports`);
    // console.log(`📋 [CAMPAIGN REPORTS] ${JSON.stringify(data, null, 2)}`);
    // Return as formatted JSON string
    return JSON.stringify(data, null, 2);
    
  } catch (error: any) {
    console.error(`❌ [CAMPAIGN REPORTS ERROR]`, error.message);
    throw new Error(`Campaign reports fetch failed: ${error.message}`);
  }
}