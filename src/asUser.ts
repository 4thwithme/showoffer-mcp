import { graphql } from '@octokit/graphql';

import type { GraphqlFn } from './github/client.ts';

/** A GitHub login: letters, digits and single hyphens, at most 39 characters. */
const LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

/** The `viewer` field of a query, with its directive when it has one; never a word in a name. */
const VIEWER_FIELD = /\bviewer(\s*(?:@include\([^)]*\)\s*)?\{)/g;

/**
 * A transport that reads a named person instead of the owner of the token: each `viewer` field
 * becomes `viewer: user(login: "...")`, so the answers keep their shape and the scan code stays
 * the site's. The token of a GitHub Action belongs to a bot, so this is how it reads a profile.
 * GitHub still shows only what the token may see: public work, for that token.
 */
export function asUser(login: string, transport: GraphqlFn = graphql): GraphqlFn {
  if (!LOGIN.test(login)) {
    throw new Error('The user must be a GitHub login, such as octocat.');
  }
  const run = async (query: string, parameters?: Record<string, unknown>): Promise<unknown> =>
    transport(query.replace(VIEWER_FIELD, `viewer: user(login: "${login}")$1`), parameters);
  return run as unknown as GraphqlFn;
}
