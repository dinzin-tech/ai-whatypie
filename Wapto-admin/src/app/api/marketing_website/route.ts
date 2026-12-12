import { NextRequest } from "next/server";
import { forwardMarketingRequest } from "@/src/lib/marketing-proxy";

export async function GET(request: NextRequest) {
  return forwardMarketingRequest(request, "/marketing-website", "GET");
}

export async function PUT(request: NextRequest) {
  return forwardMarketingRequest(request, "/marketing-website/draft", "PUT");
}
