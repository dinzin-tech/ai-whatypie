/* eslint-disable @typescript-eslint/no-explicit-any */
import { baseApi } from "./baseApi";

export const jathreApi = baseApi
  .enhanceEndpoints({
    addTagTypes: ["JathreOverview", "JathreIncidents", "JathreVolunteers", "JathreLocations", "JathreAnalytics", "JathreConfig"],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      getJathreOverview: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/overview", method: "GET", params: params || {} }),
        providesTags: ["JathreOverview"],
      }),
      getJathreIncidents: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/incidents", method: "GET", params: params || {} }),
        providesTags: ["JathreIncidents"],
      }),
      getJathreIncidentDetail: builder.query<any, string>({
        query: (id) => ({ url: `/jathre/incidents/${id}`, method: "GET" }),
        providesTags: (res, err, id) => [{ type: "JathreIncidents", id }],
      }),
      createJathreIncident: builder.mutation<any, Record<string, any>>({
        query: (body) => ({ url: "/jathre/incidents", method: "POST", body }),
        invalidatesTags: ["JathreIncidents", "JathreOverview", "JathreAnalytics"],
      }),
      updateJathreIncident: builder.mutation<any, { id: string; [key: string]: any }>({
        query: ({ id, ...body }) => ({ url: `/jathre/incidents/${id}`, method: "PATCH", body }),
        invalidatesTags: (res, err, { id }) => ["JathreIncidents", { type: "JathreIncidents", id }, "JathreOverview", "JathreAnalytics", "JathreVolunteers"],
      }),
      getJathreMapPoints: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/map", method: "GET", params: params || {} }),
        providesTags: ["JathreIncidents", "JathreLocations"],
      }),
      getJathreVolunteers: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/volunteers", method: "GET", params: params || {} }),
        providesTags: ["JathreVolunteers"],
      }),
      createJathreVolunteer: builder.mutation<any, Record<string, any>>({
        query: (body) => ({ url: "/jathre/volunteers", method: "POST", body }),
        invalidatesTags: ["JathreVolunteers", "JathreOverview"],
      }),
      updateJathreVolunteer: builder.mutation<any, { id: string; [key: string]: any }>({
        query: ({ id, ...body }) => ({ url: `/jathre/volunteers/${id}`, method: "PATCH", body }),
        invalidatesTags: ["JathreVolunteers", "JathreOverview"],
      }),
      getJathreLocations: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/locations", method: "GET", params: params || {} }),
        providesTags: ["JathreLocations"],
      }),
      saveJathreLocation: builder.mutation<any, { id?: string; [key: string]: any }>({
        query: ({ id, ...body }) => ({
          url: id ? `/jathre/locations/${id}` : "/jathre/locations",
          method: id ? "PUT" : "POST",
          body,
        }),
        invalidatesTags: ["JathreLocations"],
      }),
      deleteJathreLocation: builder.mutation<any, string>({
        query: (id) => ({ url: `/jathre/locations/${id}`, method: "DELETE" }),
        invalidatesTags: ["JathreLocations"],
      }),
      getJathreAnalytics: builder.query<any, Record<string, any> | void>({
        query: (params) => ({ url: "/jathre/analytics", method: "GET", params: params || {} }),
        providesTags: ["JathreAnalytics"],
      }),
      getJathreConfig: builder.query<any, void>({
        query: () => ({ url: "/jathre/config", method: "GET" }),
        providesTags: ["JathreConfig"],
      }),
      updateJathreConfig: builder.mutation<any, Record<string, any>>({
        query: (body) => ({ url: "/jathre/config", method: "PUT", body }),
        invalidatesTags: ["JathreConfig", "JathreOverview"],
      }),
      runJathreHealthCheck: builder.mutation<any, void>({
        query: () => ({ url: "/jathre/config/health-check", method: "POST" }),
        invalidatesTags: ["JathreConfig"],
      }),
      getJathreQrOnboarding: builder.query<any, void>({
        query: () => ({ url: "/jathre/qr-onboarding", method: "GET" }),
        providesTags: ["JathreConfig"],
      }),
      testJathreBotTurn: builder.mutation<any, Record<string, any>>({
        query: (body) => ({ url: "/jathre/bot/test-turn", method: "POST", body }),
        invalidatesTags: ["JathreIncidents", "JathreOverview"],
      }),
      purgeJathreExpired: builder.mutation<any, void>({
        query: () => ({ url: "/jathre/retention/purge", method: "POST" }),
        invalidatesTags: ["JathreIncidents", "JathreOverview", "JathreAnalytics"],
      }),
      getJathreAccessAccounts: builder.query<any, void>({
        query: () => ({ url: "/jathre/access-accounts", method: "GET" }),
        providesTags: ["JathreConfig"],
      }),
      upsertJathreAccessAccount: builder.mutation<any, Record<string, any>>({
        query: (body) => ({ url: "/jathre/access-accounts", method: "POST", body }),
        invalidatesTags: ["JathreConfig", "JathreVolunteers", "JathreOverview"],
      }),
      checkJathreStorageBucket: builder.mutation<any, void>({
        query: () => ({ url: "/jathre/storage/check", method: "POST" }),
      }),
    }),
  });

export const {
  useGetJathreOverviewQuery,
  useGetJathreIncidentsQuery,
  useGetJathreIncidentDetailQuery,
  useCreateJathreIncidentMutation,
  useUpdateJathreIncidentMutation,
  useGetJathreMapPointsQuery,
  useGetJathreVolunteersQuery,
  useCreateJathreVolunteerMutation,
  useUpdateJathreVolunteerMutation,
  useGetJathreLocationsQuery,
  useSaveJathreLocationMutation,
  useDeleteJathreLocationMutation,
  useGetJathreAnalyticsQuery,
  useGetJathreConfigQuery,
  useUpdateJathreConfigMutation,
  useRunJathreHealthCheckMutation,
  useGetJathreQrOnboardingQuery,
  useTestJathreBotTurnMutation,
  usePurgeJathreExpiredMutation,
  useGetJathreAccessAccountsQuery,
  useUpsertJathreAccessAccountMutation,
  useCheckJathreStorageBucketMutation,
} = jathreApi;
