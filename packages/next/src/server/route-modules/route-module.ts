import type { IncomingMessage, ServerResponse } from 'node:http'
import type { InstrumentationOnRequestError } from '../instrumentation/types'
import type { ParsedUrlQuery } from 'node:querystring'
import type { UrlWithParsedQuery } from 'node:url'
import type { PrerenderManifest } from '../../build'
import type { DevRoutesManifest } from '../lib/router-utils/setup-dev-bundler'
import type { RouteDefinition } from '../route-definitions/route-definition'
import type { DeepReadonly } from '../../shared/lib/deep-readonly'

import {
  BUILD_ID_FILE,
  BUILD_MANIFEST,
  NEXT_FONT_MANIFEST,
  PRERENDER_MANIFEST,
  REACT_LOADABLE_MANIFEST,
  ROUTES_MANIFEST,
} from '../../shared/lib/constants'
import { parseReqUrl } from '../../lib/url'
import {
  normalizeLocalePath,
  type PathLocale,
} from '../../shared/lib/i18n/normalize-locale-path'
import { isDynamicRoute } from '../../shared/lib/router/utils'
import { removePathPrefix } from '../../shared/lib/router/utils/remove-path-prefix'
import {
  RouterServerContextSymbol,
  routerServerGlobal,
} from '../lib/router-utils/router-server-context'
import { getServerUtils } from '../server-utils'
import { detectDomainLocale } from '../../shared/lib/i18n/detect-domain-locale'
import { getHostname } from '../../shared/lib/get-hostname'
import { checkIsOnDemandRevalidate } from '../api-utils'
import type { PreviewData } from '../../types'
import type { BuildManifest } from '../get-page-files'
import type { ReactLoadableManifest } from '../load-components'
import type { NextFontManifest } from '../../build/webpack/plugins/next-font-manifest-plugin'

/**
 * RouteModuleOptions is the options that are passed to the route module, other
 * route modules should extend this class to add specific options for their
 * route.
 */
export interface RouteModuleOptions<
  D extends RouteDefinition = RouteDefinition,
  U = unknown,
> {
  readonly definition: Readonly<D>
  readonly userland: Readonly<U>
  readonly distDir: string
}

/**
 * RouteHandlerContext is the base context for a route handler.
 */
export interface RouteModuleHandleContext {
  /**
   * Any matched parameters for the request. This is only defined for dynamic
   * routes.
   */
  params: Record<string, string | string[] | undefined> | undefined
}

/**
 * RouteModule is the base class for all route modules. This class should be
 * extended by all route modules.
 */
export abstract class RouteModule<
  D extends RouteDefinition = RouteDefinition,
  U = unknown,
> {
  /**
   * The userland module. This is the module that is exported from the user's
   * code. This is marked as readonly to ensure that the module is not mutated
   * because the module (when compiled) only provides getters.
   */
  public readonly userland: Readonly<U>

  /**
   * The definition of the route.
   */
  public readonly definition: Readonly<D>

  /**
   * The shared modules that are exposed and required for the route module.
   */
  public static readonly sharedModules: any

  public isDev: boolean
  public distDir: string
  public projectDir: string

  constructor({ userland, definition, distDir }: RouteModuleOptions<D, U>) {
    this.userland = userland
    this.definition = definition
    this.isDev = process.env.NODE_ENV === 'development'
    this.distDir = distDir

    if (process.env.NEXT_RUNTIME === 'edge') {
      this.projectDir = ''
    } else {
      this.projectDir =
        routerServerGlobal[RouterServerContextSymbol]?.dir || process.cwd()
    }
  }

  public async instrumentationOnRequestError(
    ...args: Parameters<InstrumentationOnRequestError>
  ) {
    // this is only handled here for node, for edge it
    // is handled in the adapter/loader instead
    if (process.env.NEXT_RUNTIME !== 'edge') {
      const { instrumentationOnRequestError } = await import(
        '../lib/router-utils/instrumentation-globals.external'
      )

      return instrumentationOnRequestError(
        this.projectDir,
        this.distDir,
        ...args
      )
    }
  }

  public async prepare(
    req: IncomingMessage,
    res: ServerResponse,
    {
      srcPage,
      multiZoneDraftMode,
    }: {
      srcPage: string
      multiZoneDraftMode?: boolean
    }
  ): Promise<
    | {
        buildId: string
        locale?: string
        locales?: readonly string[]
        defaultLocale?: string
        query: ParsedUrlQuery
        originalPathname: string
        originalQuery: ParsedUrlQuery
        params: ParsedUrlQuery
        parsedUrl: UrlWithParsedQuery
        previewData: PreviewData
        isDraftMode: boolean
        buildManifest: DeepReadonly<BuildManifest>
        nextFontManifest: DeepReadonly<NextFontManifest>
        reactLoadableManifest: DeepReadonly<ReactLoadableManifest>
        routesManifest: DeepReadonly<DevRoutesManifest>
        prerenderManifest: DeepReadonly<PrerenderManifest>
        isOnDemandRevalidate: boolean
        revalidateOnlyGenerated: boolean
      }
    | undefined
  > {
    // "prepare" is only needed for node runtime currently
    // if we want to share the normalizing logic here
    // we ill need to allow passing in the i18n and similar info
    if (process.env.NEXT_RUNTIME !== 'edge') {
      const { loadManifestFromRelativePath } = await import(
        '../load-manifest.external'
      )
      const { ensureInstrumentationRegistered } = await import(
        '../lib/router-utils/instrumentation-globals.external'
      )

      const [
        routesManifest,
        prerenderManifest,
        buildManifest,
        reactLoadableManifest,
        nextFontManifest,
        buildId,
      ] = await Promise.all([
        loadManifestFromRelativePath<DevRoutesManifest>(
          this.projectDir,
          this.distDir,
          ROUTES_MANIFEST
        ),
        loadManifestFromRelativePath<PrerenderManifest>(
          this.projectDir,
          this.distDir,
          PRERENDER_MANIFEST
        ),
        loadManifestFromRelativePath<BuildManifest>(
          this.projectDir,
          this.distDir,
          BUILD_MANIFEST
        ),
        loadManifestFromRelativePath<ReactLoadableManifest>(
          this.projectDir,
          this.distDir,
          REACT_LOADABLE_MANIFEST
        ),
        loadManifestFromRelativePath<NextFontManifest>(
          this.projectDir,
          this.distDir,
          `server/${NEXT_FONT_MANIFEST}.json`
        ),
        this.isDev
          ? 'development'
          : loadManifestFromRelativePath<any>(
              this.projectDir,
              this.distDir,
              BUILD_ID_FILE,
              true
            ),
        // ensure instrumentation is registered and pass
        // onRequestError below
        ensureInstrumentationRegistered(this.projectDir, this.distDir),
      ])
      // We need to parse dynamic route params
      // and do URL normalization here.
      // TODO: move this into server-utils for re-use
      const { basePath, i18n, rewrites } = routesManifest

      if (basePath) {
        req.url = removePathPrefix(req.url || '/', basePath)
      }

      let localeResult: PathLocale | undefined

      if (i18n) {
        const urlParts = (req.url || '/').split('?')
        localeResult = normalizeLocalePath(urlParts[0] || '/', i18n.locales)

        if (localeResult.detectedLocale) {
          req.url = `${localeResult.pathname}${
            urlParts[1] ? `?${urlParts[1]}` : ''
          }`
        }
      }

      const parsedUrl = parseReqUrl(req.url || '/')
      // if we couldn't parse the URL we can't continue
      if (!parsedUrl) {
        return
      }
      const originalPathname = parsedUrl.pathname || '/'
      const originalQuery = { ...parsedUrl.query }
      const pageIsDynamic = isDynamicRoute(srcPage)

      const serverUtils = getServerUtils({
        page: srcPage,
        i18n,
        basePath,
        rewrites,
        pageIsDynamic,
        trailingSlash: process.env.__NEXT_TRAILING_SLASH as any as boolean,
        caseSensitive: Boolean(routesManifest.caseSensitive),
      })

      const domainLocale = detectDomainLocale(
        i18n?.domains,
        getHostname(parsedUrl, req.headers),
        localeResult?.detectedLocale
      )

      const defaultLocale = domainLocale?.defaultLocale || i18n?.defaultLocale

      // Ensure parsedUrl.pathname includes locale before processing
      // rewrites or they won't match correctly.
      if (defaultLocale && !localeResult?.detectedLocale) {
        parsedUrl.pathname = `/${defaultLocale}${parsedUrl.pathname}`
      }
      const locale = localeResult?.detectedLocale || defaultLocale

      const rewriteParamKeys = Object.keys(
        serverUtils.handleRewrites(req, parsedUrl)
      )
      serverUtils.normalizeCdnUrl(req, [
        ...rewriteParamKeys,
        ...Object.keys(serverUtils.defaultRouteRegex?.groups || {}),
      ])

      const params: Record<string, undefined | string | string[]> =
        serverUtils.dynamicRouteMatcher
          ? serverUtils.dynamicRouteMatcher(
              localeResult?.pathname || parsedUrl.pathname || ''
            ) || {}
          : {}

      const query = {
        ...parsedUrl.query,
        ...params,
      }
      serverUtils.normalizeQueryParams(query)

      if (pageIsDynamic) {
        const result = serverUtils.normalizeDynamicRouteParams(query, true)

        if (result.hasValidParams) {
          Object.assign(query, result.params)
        }
      }

      const { isOnDemandRevalidate, revalidateOnlyGenerated } =
        checkIsOnDemandRevalidate(req, prerenderManifest.preview)

      let isDraftMode = false
      let previewData: PreviewData

      // For the edge runtime, we don't support preview mode in SSG.
      const { tryGetPreviewData } =
        require('../api-utils/node/try-get-preview-data') as typeof import('../api-utils/node/try-get-preview-data')

      previewData = tryGetPreviewData(
        req,
        res,
        prerenderManifest.preview,
        Boolean(multiZoneDraftMode)
      )
      isDraftMode = previewData !== false

      return {
        buildId,
        query,
        originalPathname,
        originalQuery,
        params,
        parsedUrl,
        locale,
        locales: i18n?.locales,
        defaultLocale,
        isDraftMode,
        previewData,
        buildManifest,
        nextFontManifest,
        reactLoadableManifest,
        routesManifest,
        prerenderManifest,
        isOnDemandRevalidate,
        revalidateOnlyGenerated,
      }
    }
  }
}
