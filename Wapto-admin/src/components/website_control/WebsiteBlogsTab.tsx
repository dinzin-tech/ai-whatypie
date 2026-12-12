"use client";

import { useState } from "react";
import { Edit3, ExternalLink, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/src/elements/ui/button";
import { Input } from "@/src/elements/ui/input";
import { Label } from "@/src/elements/ui/label";
import { Textarea } from "@/src/elements/ui/textarea";
import {
  useCreateMarketingBlogMutation,
  useDeleteMarketingBlogMutation,
  useGetMarketingBlogsQuery,
  useUpdateMarketingBlogMutation,
  useUploadMarketingImageMutation,
} from "@/src/redux/api/marketingWebsiteApi";
import { MarketingBlogItem } from "@/src/types/marketingWebsite";

interface Props {
  websiteUrl: string;
}

const WebsiteBlogsTab = ({ websiteUrl }: Props) => {
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Partial<MarketingBlogItem> | null>(null);

  const { data, isLoading } = useGetMarketingBlogsQuery(search ? { search } : undefined);
  const [createBlog, { isLoading: creating }] = useCreateMarketingBlogMutation();
  const [updateBlog, { isLoading: updating }] = useUpdateMarketingBlogMutation();
  const [deleteBlog] = useDeleteMarketingBlogMutation();
  const [uploadImage] = useUploadMarketingImageMutation();

  const posts = data?.data || [];

  const handleSave = async () => {
    if (!editing?.title || !editing?.excerpt || !editing?.content) {
      toast.error("Title, excerpt, and content are required");
      return;
    }
    try {
      if (editing._id) {
        await updateBlog({ id: editing._id, data: editing }).unwrap();
        toast.success("Blog post updated & website cache refreshed");
      } else {
        await createBlog(editing).unwrap();
        toast.success("Blog post created & website cache refreshed");
      }
      setEditing(null);
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string } })?.data?.message || "Failed to save blog post";
      toast.error(msg);
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this blog post?")) return;
    try {
      await deleteBlog(id).unwrap();
      toast.success("Blog post deleted");
    } catch {
      toast.error("Failed to delete blog post");
    }
  };

  if (editing) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold">{editing._id ? "Edit Blog Post" : "New Blog Post"}</h3>
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label>Title *</Label>
            <Input
              value={editing.title || ""}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            />
          </div>
          <div>
            <Label>Status</Label>
            <select
              value={editing.status || "draft"}
              onChange={(e) => setEditing({ ...editing, status: e.target.value as "draft" | "published" })}
              className="mt-1 w-full h-10 rounded-lg border border-gray-200 dark:border-(--card-border-color) bg-white dark:bg-(--dark-body) px-3 text-sm"
            >
              <option value="draft">Draft</option>
              <option value="published">Published</option>
            </select>
          </div>
        </div>
        <div>
          <Label>Excerpt *</Label>
          <Textarea
            rows={2}
            value={editing.excerpt || ""}
            onChange={(e) => setEditing({ ...editing, excerpt: e.target.value })}
          />
        </div>
        <div>
          <Label>Featured Image URL</Label>
          <div className="flex gap-2">
            <Input
              value={editing.featured_image || ""}
              placeholder="https://..."
              onChange={(e) => setEditing({ ...editing, featured_image: e.target.value })}
            />
            <label className="px-3 py-2 text-xs font-medium rounded-lg border cursor-pointer hover:bg-gray-50 shrink-0">
              Upload
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const fd = new FormData();
                  fd.append("image", file);
                  try {
                    const res = await uploadImage(fd).unwrap();
                    if (res?.imageUrl) setEditing({ ...editing, featured_image: res.imageUrl });
                  } catch {
                    toast.error("Image upload failed");
                  }
                }}
              />
            </label>
          </div>
        </div>
        <div>
          <Label>Content (HTML) *</Label>
          <Textarea
            rows={12}
            className="font-mono text-xs"
            value={editing.content || ""}
            onChange={(e) => setEditing({ ...editing, content: e.target.value })}
          />
        </div>
        <div className="flex gap-2">
          <Button type="button" onClick={handleSave} disabled={creating || updating}>
            {creating || updating ? "Saving..." : "Save Post"}
          </Button>
          <Button type="button" variant="outline" onClick={() => setEditing(null)}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input
          placeholder="Search blog posts..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="max-w-xs"
        />
        <Button
          type="button"
          size="sm"
          onClick={() => setEditing({ title: "", excerpt: "", content: "", status: "published" })}
        >
          <Plus className="w-4 h-4 mr-1" /> New Blog Post
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-gray-500 py-8 text-center">Loading blog posts...</p>
      ) : posts.length === 0 ? (
        <p className="text-sm text-gray-500 py-8 text-center">No blog posts created from admin yet.</p>
      ) : (
        <div className="divide-y divide-gray-100 dark:divide-(--card-border-color) border rounded-xl">
          {posts.map((post) => (
            <div key={post._id} className="p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-sm truncate">{post.title}</p>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                      post.status === "published"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {post.status}
                  </span>
                </div>
                <p className="text-xs text-gray-500 truncate mt-0.5">/blog/{post.slug}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {post.status === "published" && (
                  <a
                    href={`${websiteUrl}/blog/${post.slug}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-2 text-gray-500 hover:text-primary"
                    title="View live"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(post)}>
                  <Edit3 className="w-4 h-4" />
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => handleDelete(post._id)}>
                  <Trash2 className="w-4 h-4 text-red-500" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default WebsiteBlogsTab;
