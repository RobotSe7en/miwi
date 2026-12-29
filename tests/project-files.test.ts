import { test, expect } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { projectItem } from '../src/host/project-files.ts'

test('项目文件按目录读取，支持普通文本与图片，拒绝跨项目、Git 元数据与特殊文件', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wim-files-')))
  const project = join(root, '项目')
  try {
    await mkdir(join(project, 'src'), { recursive: true })
    await mkdir(join(project, '.git'))
    await writeFile(join(project, 'src', '名字.ts'), 'let 名字 = 1\n')
    await writeFile(join(project, '.git', 'HEAD'), '内部')
    await writeFile(join(root, 'other'), '其他项目')
    await writeFile(join(project, 'b.txt'), '')
    await symlink(root, join(project, 'out'))
    await symlink(join(project, '.git'), join(project, 'gitdir'))
    expect(await projectItem(project, '')).toEqual({
      kind: 'directory',
      entries: [
        { name: 'src', directory: true },
        { name: 'b.txt', directory: false },
      ],
    })
    expect(await projectItem(project, 'src/名字.ts')).toEqual({
      kind: 'text',
      text: 'let 名字 = 1\n',
    })
    expect(await projectItem(project, 'b.txt')).toEqual({ kind: 'text', text: '' })
    for (const path of [
      '../other',
      'out/other',
      '.git/HEAD',
      'gitdir/HEAD',
      '/other',
      'src/../b.txt',
    ]) {
      await expect(projectItem(project, path)).rejects.toThrow()
    }
    await writeFile(join(project, 'binary'), Buffer.from([0, 1, 2]))
    await expect(projectItem(project, 'binary')).rejects.toThrow(/二进制/)
    await writeFile(
      join(project, 'photo.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    expect(await projectItem(project, 'photo.png')).toMatchObject({
      kind: 'image',
      src: expect.stringMatching(/^data:image\/png;base64,/),
    })
    await writeFile(join(project, 'big.txt'), 'x'.repeat(1024 * 1024 + 1))
    await expect(projectItem(project, 'big.txt')).rejects.toThrow(/过大/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
