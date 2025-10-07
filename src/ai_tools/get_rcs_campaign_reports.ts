import { RCSCampaignReportsResponse } from '../types';

/**
 * Fetch campaign reports from RCS API
 * @param token - Authentication token for RCS API
 * @returns JSON string of campaign reports
 */
export async function getrcsCampaignReports(token: string): Promise<string> {
  console.log(`\n📊 [CAMPAIGN REPORTS] Fetching reports...`);
  
  try {
    const response = await fetch('https://hub.telinfy.com/rcswebapi/Campaigns', {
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

    const data: RCSCampaignReportsResponse = await response.json() as RCSCampaignReportsResponse;
    
    console.log(`✅ [CAMPAIGN REPORTS] Fetched ${data.message?.length || 0} reports`);
    
    // Return as formatted JSON string
    return JSON.stringify(data, null, 2);
    
  } catch (error: any) {
    console.error(`❌ [CAMPAIGN REPORTS ERROR]`, error.message);
    throw new Error(`Campaign reports fetch failed: ${error.message}`);
  }
}