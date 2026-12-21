export const imageCardTags = [
  { id: 'red', label: '红色', color: '#FF505E' },
  { id: 'orange', label: '橙色', color: '#FF9F3D' },
  { id: 'yellow', label: '黄色', color: '#FFD300' },
  { id: 'green', label: '绿色', color: '#00D570' },
  { id: 'blue', label: '蓝色', color: '#00A3FF' },
  { id: 'purple', label: '紫色', color: '#E74EED' },
] as const

export type ImageCardTagColor = (typeof imageCardTags)[number]['id']
