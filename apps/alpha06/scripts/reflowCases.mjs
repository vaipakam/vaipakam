// A zoomed 1280 × 1024 window has fewer CSS pixels. Raising only the device
// scale would leave the layout unchanged. Test text resizing separately.
export const modes=[
  ['zoom200',640,512,1], ['zoom400',320,256,1],
  ['mobileText',390,844,2], ['desktopText',1366,900,2],
]

export function layoutIssues(viewport, content, elements) {
  const issues=[]
  if(content>viewport+1)issues.push('page width '+content+' exceeds '+viewport)
  for(const {label,width,height,scrollWidth,scrollHeight,scrollable} of elements){
    if(!width || !height)continue
    if(scrollWidth>width+2 || (!scrollable && scrollHeight>height+2))issues.push(label)
  }
  return issues
}
