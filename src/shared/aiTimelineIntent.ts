const TIMELINE_VISUAL_TOPIC =
  /(?:时间轴|时间线|\btimeline\b).{0,24}(?:图|案例|示例|样例|排版|设计|参考|\b(?:images?|examples?|designs?|layouts?|references?|templates?|graphics?)\b)|(?:图|案例|示例|样例|排版|设计|参考|\b(?:images?|examples?|designs?|layouts?|references?|templates?|graphics?)\b).{0,24}(?:时间轴|时间线|\btimeline\b)/iu;
const VISUAL_LOOKUP_COMMAND =
  /^(?:(?:请(?:你|帮我)?|帮我|能否|可以|能不能|先|去)\s*)*(?:(?:在网上|上网|网上|在线)\s*)?(?:查找|寻找|找(?:一?下|一找)?|搜索|搜(?:一?下|一搜)?|检索|查看|看看|给我(?:看|展示)|展示|推荐)|^(?:(?:please|can you|could you|would you|help me)\s+)*(?:find|search for|look up|browse|show me|recommend)\b/iu;
const PUBLIC_VISUAL_REFERENCE =
  /网上|上网|网络|互联网|在线|公开|社区|论坛|\b(?:online|internet|web|public|community)\b/iu;
const PRIVATE_VISUAL_REFERENCE =
  /(?:不要|不必|不许|不准|别|无需|不需要|禁止|不要再)\s*(?:上网|联网|查找网上|搜索网上|网上找|搜索网络|搜索社区)|(?:只在|只查|只看|只用|仅用).{0,16}(?:当前|我的|这份|本篇)?.{0,2}(?:笔记|文档|白板|本地)|\b(?:do not|don't|never)\s+(?:browse|search|find|use)\b[^.!?]{0,28}\b(?:web|online|internet|public)\b/iu;
const SPECIFIC_VISUAL_SOURCE =
  /(?:小红书|花瓣|站酷|抖音|\b(?:Pinterest|Behance|Dribbble|Figma|GitHub|Reddit|Twitter|Canva)\b|https?:\/\/)/iu;
const COMPOUND_VISUAL_EDIT =
  /(?:[，,。；;]\s*|然后|接着|再|并)\s*(?:直接|帮我|请)?\s*(?:写入|保存到|追加到|插入|绘制|生成|原位|重画|重绘|优化|改进|修改|更新|替换)|\b(?:then|and)\s+(?:apply|replace|edit|redraw|improve|insert|update|save|write|create)\b/iu;

export function isTimelineExampleRequest(prompt: string): boolean {
  const text = prompt.trim();
  return (
    VISUAL_LOOKUP_COMMAND.test(text) &&
    PUBLIC_VISUAL_REFERENCE.test(text) &&
    TIMELINE_VISUAL_TOPIC.test(text) &&
    !PRIVATE_VISUAL_REFERENCE.test(text) &&
    !SPECIFIC_VISUAL_SOURCE.test(text) &&
    !COMPOUND_VISUAL_EDIT.test(text)
  );
}

export function isTimelineExampleFollowUp(prompt: string): boolean {
  const text = prompt.trim().replace(/[。！？!?？.]+$/u, '');
  return /^(?:(?:请|请你)\s*)?(?:你(?:刚才)?(?:查|找|搜|检索)(?:到|的|到的)?(?:的)?(?:东西|图|图片|案例|示例|参考|结果)?|(?:刚才的)?(?:搜索|检索)?结果|(?:图片?|参考图|链接|案例|示例))\s*(?:在(?:哪(?:儿|里)?|什么地方)|呢)$|^(?:(?:请|请你)\s*)?(?:(?:再(?:给我)?(?:看|展示|发)(?:一?次|一?下)?)(?:刚才的)?(?:搜索结果|结果|图|图片|案例|示例|链接)?|(?:给我|展示)(?:看)?(?:刚才的|你(?:搜|找)到的)(?:图|图片|结果|案例|示例|链接))$|^(?:where (?:is|are) (?:it|they|the (?:results|images|links|examples))|show (?:me )?(?:the )?(?:results|images|examples|links)(?: again)?)$/iu.test(
    text
  );
}
