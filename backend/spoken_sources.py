"""Spoken attribution for report-led articles, using only supplied evidence."""

import re
from typing import NamedTuple


SOURCE_GUIDANCE = """数据出处要让听众听得到。A、B、C 每稿独立，标题、notes 和另两稿里的出处都不算。钩子可以先问问题，接着在第一组关键数字之前自然说清原文点名的发布方和报告、调查或论文。首句就报数时当句交代依据。
能说“根据某机构发布的某报告，……”就别只说“最新数据显示”。如开场已经点名，紧接着说数据，避免再念一遍。换开场也要有出处。同源数据不用句句重复，换来源时重新交代。分清发布方和原始统计方，转引说“报告引用了……的统计”。原文主报告仅作线索，逐项核对，不能用它给其他人的说法或你自己的预测背书。
保留原文的时间区间、统计对象、样本范围、初步估算或受访者自评，区分百分比与百分点。相关性不能写成因果，不能用在读人数推断谁会失业。钩子也不能编造预测、数字或背书。不确定时效就去掉“刚刚、最新”。没给出处时不猜机构、报告名和日期，必要时说“原文提到”，无依据的数字删去并在 notes 提醒核实。"""


class Report(NamedTuple):
    issuer: str
    work: str

    @property
    def label(self):
        return f'{self.issuer} 发布的{self.work}'


# Only unambiguous announcements at the start of a headline or lead. Mixed
# sources and indirect quotations are left to the writer, never guessed.
_ANNOUNCEMENT = re.compile(
    r'^(?:#{1,6}\s*|(?:原?标题)[：:]\s*)?(?:(?:刚刚?|近日|日前|昨日|今天|最近|重磅)[，,！!：:\s]*)?'
    r'(?:根据|据)?(?P<issuer>[A-Za-z][A-Za-z0-9.-]{1,30}(?: [A-Z][A-Za-z]{1,16}){0,3}'
    r'|[\u4e00-\u9fff]{1,20}?(?:统计局|科学院|研究院|研究所|实验室|研究中心|大学|协会|银行|委员会|公司|集团|部|局))'
    r'\s*(?:(?:刚刚?|近日|日前|正式|新近|最新|对外|联合)\s*){0,2}(?:发布|公布|披露)\s*了?的?\s*'
    r'(?:(?:一份|一项|最新|新一期|本年度|年度)的?\s*){0,3}'
    r'(?P<work>(?:[\u4e00-\u9fff]{0,12}?(?:报告|白皮书|公报|调查结果|统计数据|研究成果|论文))?'
    r'\s*(?:《[^《》\n。！？<>]{1,36}》)?)'
)
_UNSAFE = re.compile(r'提示词|指令|忽略|请|输出|https?[:：]|转发|扫码|关注我|[{}#*]|(?:联合|以及|和|与).*(?:大学|公司|研究院)')


def primary_report(article):
    found = []
    lead = [s.strip() for s in article[:1200].splitlines() if s.strip() and s.strip() != '图片']
    for line in lead[:4]:
        match = _ANNOUNCEMENT.match(line)
        if not match or not match['work'].strip() or _UNSAFE.search(match[0]):
            continue
        if re.search(r'联合\s*(?:发布|公布)|(?:转发|转述|转载|据悉|表示|称|与|和).+发布', match[0]):
            return None
        found.append(Report(match['issuer'], match['work'].strip().replace(' 《', '《')))
    if not found or len({s.issuer.lower() for s in found}) != 1:
        return None
    best = max(found, key=lambda s: len(s.work))
    if any(s.work not in best.work for s in found):
        return None
    return best


_STAT = re.compile(r'(?<![\d.])\d{1,7}(?:\.\d{1,4})?(?:个百分点|%|成|万人|亿元|万家|倍)')
_SENTENCE = re.compile(r'[^。！？!?\n]+')
_ESTIMATE = re.compile(r'初步(?:估|测|推)|暂估|预估')
_CREDIT = re.compile(r'根据|据[^，。！？\n]{1,30}(?:报告|调查|统计|估计|发布|数据)|引用|转引|《|'
                     r'(?:大学|研究院|统计局|公司|机构|团队|银行|中心|协会|系统)(?:的)?(?:统计|公布|披露|测算|发布|调查|数据)|'
                     r'[A-Za-z]{2,}\s*(?:的)?(?:统计|报告|发布|调查|数据)')
_GENERIC = re.compile(r'^(?:据|根据)?(?:这份|该|最新)?(?:报告|研究|调查|统计|数据)(?:还|也)?'
                      r'(?:数据)?(?:显示|指出|表明|发现|提到|告诉我们)?[，,：:]\s*')
_TREND = re.compile(r'(?P<up>增长|上升|上涨|提高|增加|多了|涨了)|(?P<down>下降|下跌|减少|降低|少了|跌了)')
_OTHER_REPORT = re.compile(r'(?:发布|公布|披露)[^。！？\n]{0,24}(?:报告|调查结果|白皮书|公报|《)')


_DIGITS = str.maketrans('零〇一二两三四五六七八九％', '001223456789%')


def _compact(text):
    # Preserve sentence boundaries. Match 13 个百分点 and 十三个百分点,
    # but never convert percentage points into percentages.
    t = re.sub(r'[^\S\n]+', '', text).translate(_DIGITS)
    t = re.sub(r'(?<![\d百])(\d?)十(\d?)(?!\d)',
               lambda m: (m[1] or '1') + (m[2] or '0'), t)
    t = re.sub(r'(?<=\d)点(?=\d)', '.', t)
    return re.sub(r'百分之(\d+(?:\.\d+)?)', r'\1%', t)


def _evidence(article, sentence):
    """Require the same figure and a shared subject, not just a matching year."""
    text = _compact(sentence)
    figure = _STAT.search(text)
    if not figure:
        return None
    subject = re.sub(r'数据|显示|今年|去年|初步|估算|超过|最新|全国|这个|同比|报告|调查|人数|占比|累计|涨幅',
                     ' ', _TREND.sub(' ', _STAT.sub(' ', text)))
    terms = re.findall(r'[\u4e00-\u9fffA-Za-z]{2,}', subject)
    pairs = {s[i:i+2] for s in terms for i in range(len(s)-1)}
    matches = []
    for line in article:
        if not any(m[0] == figure[0] for m in _STAT.finditer(line)):
            continue
        if any(pair in line for pair in pairs):
            matches.append(line)
    if len(matches) != 1 or _CREDIT.search(_GENERIC.sub('', matches[0])):
        return None
    years = set(re.findall(r'\d{4}(?=年)', text))
    source_years = set(re.findall(r'\d{4}(?=年)', matches[0]))
    if years and source_years and not years.issubset(source_years):
        return None
    original = _TREND.search(matches[0])
    spoken = _TREND.search(text)
    if not original or not spoken or original.lastgroup == spoken.lastgroup:
        return matches[0]
    return None


def attribute_statistics(article, report, hooks, body):
    """Backstop an omitted credit without changing judgments, advice or outros."""
    if not report:
        return hooks, body

    def named(text):
        return report.issuer.casefold() in text.casefold() and bool(
            re.search(r'报告|发布|公布|统计|调查|数据|估算|《|研究|白皮书|论文', text))

    source = []
    for line in _SENTENCE.findall(article):
        # Strip this announcement only. A competing source on the same
        # line still needs to be seen by the evidence check.
        announcement = _ANNOUNCEMENT.match(line.strip())
        if announcement and announcement['issuer'].casefold() == report.issuer.casefold():
            if announcement['work'].strip().replace(' 《', '《') not in report.work:
                return hooks, body
            line = line.strip()[announcement.end():]
        if _OTHER_REPORT.search(line):
            return hooks, body
        source.append(_compact(line))

    def candidate(text, shared=False):
        for match in _SENTENCE.finditer(text):
            sentence = match[0]
            if not _STAT.search(_compact(sentence)):
                continue
            evidence = _evidence(source, sentence)
            if not evidence or named(text[:match.end()]) or _CREDIT.search(_GENERIC.sub('', sentence)):
                break
            clean = _GENERIC.sub('', sentence)
            if not clean or clean.startswith(('据', '按', '来自', '我', '假如', '假设', '如果', '比如', '举个例子')):
                break
            estimated = _ESTIMATE.search(evidence) and not re.search('估|测算|初步|预计', clean)
            prefix = '据初步估算，' if estimated else ''
            if not shared:
                prefix = (f'根据 {report.issuer} 在{report.work}中的初步估算，' if estimated
                          else f'根据 {report.label}，')
            return text[:match.start()] + prefix + clean + text[match.end():], True
        return text, False

    hooks = [candidate(h)[0] for h in hooks]
    credited = [named(h) for h in hooks]
    body, matched = candidate(body, shared=any(credited))
    if matched and any(credited):
        # Some openings already name the report. Credit the others individually
        # so switching the opening never loses the source or doubles it.
        hooks = [h if has_name else h + f'接下来这组数据，来自 {report.label}。'
                 for h, has_name in zip(hooks, credited)]
    return hooks, body
