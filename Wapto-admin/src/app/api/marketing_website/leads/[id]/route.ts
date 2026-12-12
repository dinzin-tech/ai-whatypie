import { NextRequest } from "next/server";
import { forwardMarketingRequest } from "@/src/lib/marketing-proxy";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return forwardMarketingRequest(request, `/marketing-website/leads/${id}`, "PUT");
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return forwardMarketingRequest(request, `/marketing-website/leads/${id}`, "DELETE");
}
