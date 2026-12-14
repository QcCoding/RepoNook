using RepoNook.Core.Models;

namespace RepoNook.Core.Tests;

public class MergeTests
{
    [Fact]
    public void AncestorSectionsPreservePreviouslyResolvedTextAndFinalNewline()
    {
        const string input = "edited\r\nanchor\r\n<<<<<<< local\r\nnew\r\n=======\r\ntopic\r\n>>>>>>> remote\r\nafter\r\n" +
            "<<<<<<< local\r\nours\r\n=======\r\ntheirs\r\n>>>>>>> remote\r\n";
        var merged = MergeText.Parse(input, 7, ancestor: "original\nanchor\nold\nafter\nlast",
            ours: "edited\nanchor\nnew\nafter\nours", theirs: "original\nanchor\ntopic\nafter\ntheirs");
        var draft = new MergeDraft(merged);
        Assert.Equal("edited\r\nanchor\r\nold\r\nafter\r\nlast", draft.Initial);
        var first = draft.Choose(draft.Initial, MergeChoice.Ours, 1);
        Assert.EndsWith("after\r\nours", first);
        var both = draft.Choose(first, MergeChoice.Theirs, 1);
        Assert.EndsWith("after\r\nours\r\ntheirs", both);
    }

    [Fact]
    public void RepeatedLinesUseGitReferenceEvenAfterExternalContextEdits()
    {
        static string Lines(string numbers) => numbers.Replace(' ', '\n') + "\n";
        var before = Lines("0 1 0 3 1 0");
        var after = Lines("3 3 1 0 3 3");
        var old = Lines("3 1 3 3");
        const string start = "<<<<<<< Updated upstream\n0\n", end = "=======\n3\n1\n1\n>>>>>>> Stashed changes\n";
        var canonical = MergeText.Parse(before + start + "||||||| base\n" + old + end + after, 7);
        foreach (var prefix in new[] { "", "external change\n" })
        {
            var merge = MergeText.Parse(prefix + before + start + end + after, 7, canonical, Lines("0 1 0 3 1 0 3 1 3 3 3 3 1 2 2 3 3 3 1 2"));
            Assert.Equal(prefix + before + old + after, new MergeDraft(merge).Initial);
        }
    }

    [Fact]
    public void ChoosingAllSkipsManuallyEditedRangesAndShiftsTheirOffsets()
    {
        var draft = new MergeDraft(new([new("old", "first", "alt"), new("\n"), new("last", "ours", "theirs")]));
        draft.Edit(5, 1, 2, draft.Initial.Length);
        var text = draft.Choose("old\nlXXst", MergeChoice.Ours);
        Assert.Equal("first\nlXXst", text);
        Assert.Equal(MergeChoice.Manual, draft.Ranges[1].Choice);
        Assert.Equal("lXXst", text[draft.Ranges[1].From..draft.Ranges[1].To]);
    }

    [Fact]
    public void MixedEndingsKeepUnchangedLinesAndInsertUsingFirstEnding()
    {
        const string before = "A\r\nB\nC\rD\n";
        Assert.Equal(before, LineAlignment.RestoreEndings(before, "A\nB\nC\nD\n"));
        Assert.Equal("A\r\nnew\r\nB\nC\rD\n", LineAlignment.RestoreEndings(before, "A\nnew\nB\nC\nD\n"));
        Assert.Equal("A\r\nupdated\r\nC\rD\n", LineAlignment.RestoreEndings(before, "A\nupdated\nC\nD\n"));
        Assert.Equal("C\rD\n", LineAlignment.RestoreEndings(before, "C\nD\n"));
    }
}
