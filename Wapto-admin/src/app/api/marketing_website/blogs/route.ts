import { NextRequest } from "next/server";
import { forwardMarketingRequest } from "@/src/lib/marketing-proxy";

export async function GET(request: NextRequest) {
  return forwardMarketingRequest(request, "/marketing-website/blogs", "GET");
}

export async function POST(request: NextRequest) {
  return forwardMarketingRequest(request, "/marketing-website/blogs", "POST");
}
