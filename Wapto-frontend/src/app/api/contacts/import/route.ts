import { getServerSession } from "next-auth";
import { authoption } from "../../auth/[...nextauth]/authOption";
import { NextRequest, NextResponse } from "next/server";
import { PUBLIC_API_URL } from "@/src/constants/route";
import { getBackendApiUrl } from "@/src/lib/server-api";

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authoption);
    const token = session?.accessToken as string | undefined;

    const formData = await request.formData();

    const response = await fetch(`${getBackendApiUrl()}/contacts/import`, {
      method: "POST",
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    });

    const rawText = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { message: rawText || "Invalid response from backend" };
    }

    if (!response.ok && !data.message && data.error) {
      data.message = data.error;
    }

    return NextResponse.json(data, { status: response.status });
  } catch (error) {
    console.error("Import contacts error:", error);
    return NextResponse.json({ message: "Failed to import contacts" }, { status: 500 });
  }
}
