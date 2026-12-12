import { baseApi } from "./baseApi";
import {
  GetAdminWebsiteResponse,
  MarketingBlogItem,
  MarketingLeadItem,
  WebsiteDocument,
} from "../../types/marketingWebsite";

export const marketingWebsiteApi = baseApi
  .enhanceEndpoints({
    addTagTypes: ["MarketingWebsite", "MarketingBlogs", "MarketingLeads"],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      getMarketingWebsite: builder.query<GetAdminWebsiteResponse, void>({
        query: () => "/marketing_website",
        providesTags: ["MarketingWebsite"],
      }),
      saveMarketingWebsiteDraft: builder.mutation<
        { success: boolean; message: string; data: { draft: WebsiteDocument; dirty: boolean } },
        Partial<WebsiteDocument>
      >({
        query: (body) => ({
          url: "/marketing_website",
          method: "PUT",
          body,
        }),
        invalidatesTags: ["MarketingWebsite"],
      }),
      publishMarketingWebsite: builder.mutation<
        { success: boolean; message: string },
        Partial<WebsiteDocument> | void
      >({
        query: (body) => ({
          url: "/marketing_website/publish",
          method: "POST",
          body: body || {},
        }),
        invalidatesTags: ["MarketingWebsite"],
      }),
      revertMarketingWebsite: builder.mutation<{ success: boolean; message: string }, void>({
        query: () => ({
          url: "/marketing_website/revert",
          method: "POST",
        }),
        invalidatesTags: ["MarketingWebsite"],
      }),
      uploadMarketingImage: builder.mutation<{ success: boolean; imageUrl: string }, FormData>({
        query: (formData) => ({
          url: "/marketing_website/upload_image",
          method: "POST",
          body: formData,
        }),
      }),
      getMarketingBlogs: builder.query<
        { success: boolean; data: MarketingBlogItem[] },
        { status?: string; search?: string } | void
      >({
        query: (params) => ({
          url: "/marketing_website/blogs",
          params: params || undefined,
        }),
        providesTags: ["MarketingBlogs"],
      }),
      createMarketingBlog: builder.mutation<
        { success: boolean; message: string; data: MarketingBlogItem },
        Partial<MarketingBlogItem>
      >({
        query: (body) => ({
          url: "/marketing_website/blogs",
          method: "POST",
          body,
        }),
        invalidatesTags: ["MarketingBlogs"],
      }),
      updateMarketingBlog: builder.mutation<
        { success: boolean; message: string; data: MarketingBlogItem },
        { id: string; data: Partial<MarketingBlogItem> }
      >({
        query: ({ id, data }) => ({
          url: `/marketing_website/blogs/${id}`,
          method: "PUT",
          body: data,
        }),
        invalidatesTags: ["MarketingBlogs"],
      }),
      deleteMarketingBlog: builder.mutation<{ success: boolean; message: string }, string>({
        query: (id) => ({
          url: `/marketing_website/blogs/${id}`,
          method: "DELETE",
        }),
        invalidatesTags: ["MarketingBlogs"],
      }),
      getMarketingLeads: builder.query<
        {
          success: boolean;
          data: {
            leads: MarketingLeadItem[];
            pagination: {
              currentPage: number;
              totalPages: number;
              totalItems: number;
              itemsPerPage: number;
            };
          };
        },
        { type?: string; status?: string; search?: string; page?: number; limit?: number } | void
      >({
        query: (params) => ({
          url: "/marketing_website/leads",
          params: params || undefined,
        }),
        providesTags: ["MarketingLeads"],
      }),
      updateMarketingLead: builder.mutation<
        { success: boolean; message: string; data: MarketingLeadItem },
        { id: string; status?: string; admin_notes?: string }
      >({
        query: ({ id, ...body }) => ({
          url: `/marketing_website/leads/${id}`,
          method: "PUT",
          body,
        }),
        invalidatesTags: ["MarketingLeads"],
      }),
      deleteMarketingLead: builder.mutation<{ success: boolean; message: string }, string>({
        query: (id) => ({
          url: `/marketing_website/leads/${id}`,
          method: "DELETE",
        }),
        invalidatesTags: ["MarketingLeads"],
      }),
    }),
  });

export const {
  useGetMarketingWebsiteQuery,
  useSaveMarketingWebsiteDraftMutation,
  usePublishMarketingWebsiteMutation,
  useRevertMarketingWebsiteMutation,
  useUploadMarketingImageMutation,
  useGetMarketingBlogsQuery,
  useCreateMarketingBlogMutation,
  useUpdateMarketingBlogMutation,
  useDeleteMarketingBlogMutation,
  useGetMarketingLeadsQuery,
  useUpdateMarketingLeadMutation,
  useDeleteMarketingLeadMutation,
} = marketingWebsiteApi;
