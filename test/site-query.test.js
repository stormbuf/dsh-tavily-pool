/**
 * `site:`-only 查询的修复：Tavily 400 的回归测试。
 *
 * Tavily 拒绝只由 `site:` 操作符组成的查询（HTTP 400: Query cannot consist only
 * of site: operators. Please provide search terms.）。这里 pin 住修复后的查询形态，
 * 以及「带检索词的查询原样放行」这条边界。
 */

import assert from 'node:assert/strict';
import test, { describe } from 'node:test';

import { repairSiteOnlyQuery } from '../lib/site-query.js';
import { searchTavily } from '../lib/tavily.js';

describe('只含 site: 操作符的查询被补上检索词', () => {
  test('站点加路径：追加路径派生出的词，site: 操作符原样保留', () => {
    assert.equal(
      repairSiteOnlyQuery('site:github.com/NousResearch/hermes-agent/releases'),
      'site:github.com/NousResearch/hermes-agent/releases nousresearch hermes agent releases',
    );
  });

  test('同一站点路径换一个 owner 也照常工作', () => {
    assert.equal(
      repairSiteOnlyQuery('site:github.com/facebook/hermes/releases'),
      'site:github.com/facebook/hermes/releases facebook hermes releases',
    );
  });

  test('只有域名：退回主机名当检索词', () => {
    assert.equal(repairSiteOnlyQuery('site:example.com'), 'site:example.com example.com');
    assert.equal(repairSiteOnlyQuery('site:www.example.com/'), 'site:www.example.com/ example.com');
  });

  test('多个只含 site: 的操作符：合并派生词并去重', () => {
    assert.equal(
      repairSiteOnlyQuery('site:github.com/NousResearch/hermes-agent/releases site:github.com/NousResearch/hermes-agent/issues'),
      'site:github.com/NousResearch/hermes-agent/releases site:github.com/NousResearch/hermes-agent/issues nousresearch hermes agent releases issues',
    );
  });

  test('带协议的站点目标不把 https 带进主机名', () => {
    assert.equal(
      repairSiteOnlyQuery('site:https://github.com/NousResearch/hermes-agent/releases'),
      'site:https://github.com/NousResearch/hermes-agent/releases nousresearch hermes agent releases',
    );
  });

  test('引号/括号/句读包住的只 site: 查询也能识别', () => {
    assert.equal(repairSiteOnlyQuery('"site:github.com"'), '"site:github.com" github.com');
    assert.equal(repairSiteOnlyQuery('(site:github.com/owner/repo)'), '(site:github.com/owner/repo) owner repo');
    assert.equal(repairSiteOnlyQuery('site:github.com/owner/repo, fact check'), 'site:github.com/owner/repo, fact check');
  });

  test('百分号编码的路径先解码再分词', () => {
    assert.equal(
      repairSiteOnlyQuery('site:zh.wikipedia.org/wiki/%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD'),
      'site:zh.wikipedia.org/wiki/%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD wiki 人工智能',
    );
  });

  test('参数、片段与大小写都不影响修复', () => {
    assert.equal(
      repairSiteOnlyQuery('SITE:GitHub.com/Owner/Repo?tab=readme#install'),
      'SITE:GitHub.com/Owner/Repo?tab=readme#install owner repo',
    );
  });
});

describe('不改写其它查询', () => {
  test('普通查询原样返回', () => {
    assert.equal(repairSiteOnlyQuery('latest hermes release github'), 'latest hermes release github');
  });

  test('site: 加检索词原样返回（Tavily 已接受这种写法）', () => {
    const query = 'site:github.com/NousResearch/hermes-agent/releases hermes agent release notes';
    assert.equal(repairSiteOnlyQuery(query), query);
  });

  test('仅有 OR 等运算符时仍视为缺少检索词', () => {
    assert.equal(
      repairSiteOnlyQuery('site:example.com/foo OR site:example.com/bar'),
      'site:example.com/foo OR site:example.com/bar foo bar',
    );
  });

  test('不是 site: 的位置、空查询与畸形输入不改写', () => {
    assert.equal(repairSiteOnlyQuery('parasite:xyz'), 'parasite:xyz');
    assert.equal(repairSiteOnlyQuery('website: example.com'), 'website: example.com');
    assert.equal(repairSiteOnlyQuery(''), '');
    assert.equal(repairSiteOnlyQuery('site:'), 'site:');
    assert.equal(repairSiteOnlyQuery(undefined), undefined);
  });
});

describe('searchTavily 发往 Tavily 的 query 已修复', () => {
  test('只 site: 的查询不再是纯操作符', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };

    await searchTavily({ apiKey: 'k', query: 'site:github.com/NousResearch/hermes-agent/releases', fetchImpl });

    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.query, 'site:github.com/NousResearch/hermes-agent/releases nousresearch hermes agent releases');
  });

  test('带检索词的查询逐字节原样发送', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    };
    const query = 'site:github.com/NousResearch/hermes-agent/releases hermes agent release notes';

    await searchTavily({ apiKey: 'k', query, fetchImpl });

    assert.equal(JSON.parse(calls[0].init.body).query, query);
  });
});
