"""Where a Ruby or Lua function ends, in code as people write it (holiday audit, round 2).

`end` closes the innermost block, so one keyword taken for an opener (or an
`end` not seen) moves the end of the function, of the ones around it and the
nesting of all of them. Every value is counted by hand.
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from measure import measure, parameter_count  # noqa: E402


def functions(extension, source):
    return {f.name: (f.start_line, f.end_line, f.complexity, f.cognitive_complexity, parameter_count(f))
            for f in measure(extension, source)}


class RubyTest(unittest.TestCase):
    def check(self, body, expected, params=''):
        """`body` inside a method with another one after it."""
        lines = body.count('\n') + 1
        found = functions('.rb', f'class A\n  def f{params}\n{body}\n  end\n\n  def g\n    1\n  end\nend\n')
        self.assertEqual(found, {'f': (2, lines + 3, *expected, params.count(',') + 1 if params else 0),
                                 'g': (lines + 5, lines + 7, 1, 0, 0)})

    def test_return_if_is_a_modifier(self):
        self.check('    return if x.nil?\n    return unless y\n    z', (3, 2))

    def test_an_if_on_the_line_after_an_assignment_has_its_own_end(self):
        self.check('    a =\n      if x\n        1\n      else\n        2\n      end', (2, 2))
        self.check('    a = \\\n      if x\n        1\n      end', (2, 1))

    def test_a_setter_may_have_a_space_before_its_parameter(self):
        source = 'class A\n  def size= value\n    @size = value\n  end\n  def twice = 2\n  def f\n    1\n  end\nend\n'
        self.assertEqual(functions('.rb', source), {'size=': (2, 4, 1, 0, 1), 'twice': (5, 5, 1, 0, 0),
                                                    'f': (6, 8, 1, 0, 0)})

    def test_the_do_of_a_loop_whose_condition_takes_two_lines(self):
        self.check('    until a ||\n          b do\n      c\n    end', (3, 2))
        self.check('    while a\n      b.each do |x|\n        c\n      end\n    end', (2, 1))

    def test_a_modifier_after_a_backslash_opens_nothing(self):
        self.check('    raise Foo, "x" \\\n      if y', (2, 1))

    def test_a_key_spelled_like_a_keyword_is_a_key(self):
        self.check('    validates :a, if: :b?, unless: [:c]\n    tag(class: "x", for: 1)', (1, 0))

    def test_endless_methods(self):
        found = functions('.rb', 'class A\n  def name = @name\n  def self.big?(a) = a > 1 && a < 9\n'
                                 '  def sum(a) = a.map do |x|\n    x if x\n  end\n  def z\n    1\n  end\nend\n')
        self.assertEqual(found, {'name': (2, 2, 1, 0, 0), 'self.big?': (3, 3, 2, 1, 1), 'sum': (4, 6, 2, 1, 1),
                                 'z': (7, 9, 1, 0, 0)})

    def test_setters_and_operators_keep_their_name_and_parameters(self):
        found = functions('.rb', 'class A\n  def v=(x)\n    @v = x\n  end\n  def []=(k, v)\n    1\n  end\n'
                                 '  def [](k)\n    1\n  end\n  def <=>(o)\n    1\n  end\n  def -@\n    1\n  end\nend\n')
        self.assertEqual({name: values[-1] for name, values in found.items()},
                         {'v=': 1, '[]=': 2, '[]': 1, '<=>': 1, '-@': 0})


class LuaTest(unittest.TestCase):
    def test_the_end_after_a_label_closes_its_loop(self):
        found = functions('.lua', 'function f(t)\n  for _, v in ipairs(t) do\n    if v then goto continue end\n'
                                  '    ::continue::\n  end\nend\nfunction g()\n  return 1\nend\n')
        self.assertEqual(found, {'f': (1, 6, 3, 4, 1), 'g': (7, 9, 1, 0, 0)})


if __name__ == '__main__':
    unittest.main()
