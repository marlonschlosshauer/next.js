import type { I18NDomains } from '../../server/config-shared'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ImageConfigComplete } from '../../shared/lib/image-config'
import { PagesRouteModule } from '../../server/route-modules/pages/module.compiled'
import { RouteKind } from '../../server/route-kind'
import { BaseServerSpan } from '../../server/lib/trace/constants'
import { getTracer, SpanKind, type Span } from '../../server/lib/trace/tracer'
import { formatUrl } from '../../shared/lib/router/utils/format-url'
import {
  RouterServerContextSymbol,
  routerServerGlobal,
} from '../../server/lib/router-utils/router-server-context'
import { interopDefault } from '../../server/app-render/interop-default'
import { getRevalidateReason } from '../../server/instrumentation/utils'
import { hoist } from './helpers'

// Import the app and document modules.
import * as document from 'VAR_MODULE_DOCUMENT'
import * as app from 'VAR_MODULE_APP'

// Import the userland code.
import * as userland from 'VAR_USERLAND'

// Re-export the component (should be the default export).
export default hoist(userland, 'default')

// Re-export methods.
export const getStaticProps = hoist(userland, 'getStaticProps')
export const getStaticPaths = hoist(userland, 'getStaticPaths')
export const getServerSideProps = hoist(userland, 'getServerSideProps')
export const config = hoist(userland, 'config')
export const reportWebVitals = hoist(userland, 'reportWebVitals')

// Re-export legacy methods.
export const unstable_getStaticProps = hoist(
  userland,
  'unstable_getStaticProps'
)
export const unstable_getStaticPaths = hoist(
  userland,
  'unstable_getStaticPaths'
)
export const unstable_getStaticParams = hoist(
  userland,
  'unstable_getStaticParams'
)
export const unstable_getServerProps = hoist(
  userland,
  'unstable_getServerProps'
)
export const unstable_getServerSideProps = hoist(
  userland,
  'unstable_getServerSideProps'
)

// Create and export the route module that will be consumed.
export const routeModule = new PagesRouteModule({
  definition: {
    kind: RouteKind.PAGES,
    page: 'VAR_DEFINITION_PAGE',
    pathname: 'VAR_DEFINITION_PATHNAME',
    // The following aren't used in production.
    bundlePath: '',
    filename: '',
  },
  distDir: process.env.__NEXT_RELATIVE_DIST_DIR || '',
  components: {
    // default export might not exist when optimized for data only
    App: app.default,
    Document: document.default,
  },
  userland,
})

export async function handler(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: {
    waitUntil: (prom: Promise<void>) => void
  }
): Promise<void> {
  let srcPage = 'VAR_DEFINITION_PAGE'

  // turbopack doesn't normalize `/index` in the page name
  // so we need to to process dynamic routes properly
  if (process.env.TURBOPACK) {
    srcPage = srcPage.replace(/\/index$/, '')
  }
  const multiZoneDraftMode = process.env
    .__NEXT_MULTI_ZONE_DRAFT_MODE as any as boolean

  const prepareResult = await routeModule.prepare(req, res, {
    srcPage,
    multiZoneDraftMode,
  })

  if (!prepareResult) {
    res.statusCode = 400
    res.end('Bad Request')
    ctx.waitUntil?.(Promise.resolve())
    return
  }

  const {
    buildId,
    query,
    params,
    parsedUrl,
    originalQuery,
    originalPathname,
    buildManifest,
    nextFontManifest,
    reactLoadableManifest,
    prerenderManifest,
    isDraftMode,
    isOnDemandRevalidate,
    locale,
    locales,
    defaultLocale,
  } = prepareResult

  const onError = routeModule.instrumentationOnRequestError.bind(routeModule)
  const hasServerProps = Boolean(getServerSideProps)
  const hasStaticProps = Boolean(getStaticProps)
  const hasGetInitialProps = Boolean(
    (userland.default || userland).getInitialProps
  )

  try {
    const method = req.method || 'GET'
    const tracer = getTracer()

    const activeSpan = tracer.getActiveScopeSpan()
    const resolvedUrl = formatUrl({
      pathname: parsedUrl.pathname,
      // make sure to only add query values from original URL
      query: originalQuery,
    })
    const isNextDataRequest =
      req.url?.startsWith('/_next/data') && (hasServerProps || hasStaticProps)

    const publicRuntimeConfig: Record<string, string> =
      routerServerGlobal[RouterServerContextSymbol]?.publicRuntimeConfig ||
      (process.env.__NEXT_PUBLIC_RUNTIME_CONFIG as any)

    const invokeRouteModule = async (span?: Span) =>
      routeModule
        .render(req, res, {
          query,
          params,
          page: 'VAR_DEFINITION_PAGE',
          renderContext: {
            isDraftMode,
            // TODO: this needs to be passed down for dev mode
            isFallback: false,
            developmentNotFoundSourcePage: srcPage,
          },
          sharedContext: {
            buildId,
            // TODO: get this from router-server global
            customServer: undefined,
            deploymentId: process.env.NEXT_DEPLOYMENT_ID,
          },
          renderOpts: {
            routeModule,
            page: srcPage,
            pageConfig: userland.config,
            Component: interopDefault(userland),
            ComponentMod: userland,
            supportsDynamicResponse: !hasStaticProps,
            buildManifest,
            nextFontManifest,
            reactLoadableManifest,

            assetPrefix: process.env.__NEXT_ASSET_PREFIX,
            strictNextHead: process.env
              .__NEXT_STRICT_NEXT_HEAD as any as boolean,
            previewProps: prerenderManifest.preview,
            images: process.env.__NEXT_IMAGE_OPTS as any as ImageConfigComplete,
            nextConfigOutput: process.env.__NEXT_CONFIG_OUTPUT as any,
            optimizeCss: process.env.__NEXT_OPTIMIZE_CSS,
            nextScriptWorkers: process.env.__NEXT_SCRIPT_WORKERS,
            domainLocales: process.env
              .__NEXT_I18N_DOMAINS as any as I18NDomains,
            crossOrigin: process.env.__NEXT_CROSS_ORIGIN as any,

            multiZoneDraftMode,
            basePath: process.env.__NEXT_BASE_PATH || '',
            canonicalBase: process.env.__NEXT_CANONICAL_BASE || '',
            ampOptimizerConfig: process.env.__NEXT_AMP_OPTIMIZER_CONFIG as any,
            disableOptimizedLoading: process.env
              .__NEXT_DISABLE_OPTIMIZED_LOADING as any as boolean,
            largePageDataBytes: process.env
              .__NEXT_LARGE_PAGE_DATA_BYTES as any as number,
            // Only the `publicRuntimeConfig` key is exposed to the client side
            // It'll be rendered as part of __NEXT_DATA__ on the client side
            runtimeConfig:
              Object.keys(publicRuntimeConfig).length > 0
                ? publicRuntimeConfig
                : undefined,

            // TODO: pull from process.env or manifest?
            // isExperimentalCompile: true,

            experimental: {
              clientTraceMetadata: process.env
                .__NEXT_CLIENT_TRACE_METADATA as any as string[],
            },

            locale,
            locales,
            defaultLocale,

            isNextDataRequest,

            resolvedUrl,
            // For getServerSideProps and getInitialProps we need to ensure we use the original URL
            // and not the resolved URL to prevent a hydration mismatch on
            // asPath
            resolvedAsPath:
              hasServerProps || hasGetInitialProps
                ? formatUrl({
                    // we use the original URL pathname less the _next/data prefix if
                    // present
                    pathname: isNextDataRequest
                      ? originalPathname
                          .replace(/\/_next\/data\/[^/]{1,}/, '')
                          .replace(/\.json$/, '')
                      : originalPathname,
                    query: originalQuery,
                  })
                : resolvedUrl,

            isOnDemandRevalidate,
          },
        })
        .finally(() => {
          if (!span) return

          span.setAttributes({
            'http.status_code': res.statusCode,
            'next.rsc': false,
          })

          const rootSpanAttributes = tracer.getRootSpanAttributes()
          // We were unable to get attributes, probably OTEL is not enabled
          if (!rootSpanAttributes) {
            return
          }

          if (
            rootSpanAttributes.get('next.span_type') !==
            BaseServerSpan.handleRequest
          ) {
            console.warn(
              `Unexpected root span type '${rootSpanAttributes.get(
                'next.span_type'
              )}'. Please report this Next.js issue https://github.com/vercel/next.js`
            )
            return
          }

          const route = rootSpanAttributes.get('next.route')
          if (route) {
            const name = `${method} ${route}`

            span.setAttributes({
              'next.route': route,
              'http.route': route,
              'next.span_name': name,
            })
            span.updateName(name)
          } else {
            span.updateName(`${method} ${req.url}`)
          }
        })

    // TODO: activeSpan code path is for when wrapped by
    // next-server can be removed when this is no longer used
    if (activeSpan) {
      await invokeRouteModule(activeSpan)
    } else {
      await tracer.withPropagatedContext(req.headers, () =>
        tracer.trace(
          BaseServerSpan.handleRequest,
          {
            spanName: `${method} ${req.url}`,
            kind: SpanKind.SERVER,
            attributes: {
              'http.method': method,
              'http.target': req.url,
            },
          },
          invokeRouteModule
        )
      )
    }
  } catch (err) {
    await onError(
      err,
      {
        path: req.url || '/',
        headers: req.headers,
        method: req.method || 'GET',
      },
      {
        routerKind: 'Pages Router',
        routePath: srcPage,
        routeType: 'render',
        revalidateReason: getRevalidateReason({
          isRevalidate: hasStaticProps,
          isOnDemandRevalidate,
        }),
      }
    )

    // rethrow so that we can handle serving error page
    throw err
  } finally {
    // We don't allow any waitUntil work in pages API routes currently
    // so if callback is present return with resolved promise since no
    // pending work
    ctx.waitUntil?.(Promise.resolve())
  }
}
