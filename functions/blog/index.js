import {feed} from '../_lib/public-feed.js';
export const onRequestGet = ctx => feed(ctx,'archive');
